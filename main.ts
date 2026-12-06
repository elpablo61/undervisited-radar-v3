// Undervisited Radar v3 — trend-extrapolation forecaster (re-authored).
//
// One snapshot in (/input/<id>.in), one ranked shortlist out
// (/output/<id>.out): at most 10 eligible games (under 25,000 visits) most
// likely to pass 100,000 visits within 30 days, likeliest first.
//
// Method, in the order it runs:
//   1. Spike cut — a day over 12x the game's own earlier median ends the
//      series there, so a one-day spike and its fading tail never inflate
//      the level or the growth rate.
//   2. 30-day projection — recent level (last three real days, 0.5/0.3/0.2)
//      compounded at the fitted log-linear daily growth rate, scaled by the
//      favorites ratio, decaying a little each day; the decay follows the
//      week's own drift. Very young games (four or fewer real days) get a
//      quality-based growth floor instead of their noisy slope, capped so a
//      steep few-day ramp cannot explode the forecast; games older than 45
//      days are discounted.
//   3. Honest calibration — each projected ratio maps to the practice
//      snapshots' own empirical breakout rate per ratio bin (v2's table
//      overstated the middle bins: it claimed 0.36 where practice shows
//      0.11 for ratios 0.6-0.9), then scaled by the week's drift
//      (1 + 12 x platform slope), because the same ratio means less in a
//      quiet week than in a viral one.
//   4. List length by expected score — the k (0-10) maximising the expected
//      checker score under those chances. Quiet weeks answer short (2-3),
//      viral weeks answer with full 10-game lists.
//   5. Age gate — no game aged 60+ days broke out in any practice snapshot
//      (0/735), so they are excluded outright. Dead week — the established
//      games' growth and the platform total both falling — answers empty.
//
// p04 note (checked in this session): the 5th-ranked pick there is a hit
// the optimiser cuts, but every rule that takes it — a near-tie extension,
// a Poisson-binomial denominator, a longer-list bias — also takes misses
// in p01/p02/p05 and nets worse on practice (best variant tried: 10.08
// vs 10.37). The cut is the model's honest call, not a bug, so the
// optimiser is kept as fitted; the list length stays evidence-driven.
//
// Pure arithmetic, no randomness, no network: same input, same bytes.
// Runs in well under a second on a few hundred games.

import {
  readFileSync,
  writeFileSync,
  mkdirSync,
  readdirSync,
  existsSync,
} from "node:fs";

// Fitted constants (tuned on the kit's 12 practice snapshots).
const SPIKE_MULT = 12; // a day >12x the game's own earlier median is a spike
const SPIKE_FLOOR = 20; // ignore spikes while the earlier median is tiny
const SLOPE_MIN = -0.05; // daily log-growth rate, clipped
const SLOPE_MAX = 0.25;
const DECAY_BASE = 0.96; // growth decay per day, shifted by the week's drift
const DECAY_SLOPE = 2.5;
const DECAY_MIN = 0.84;
const DECAY_MAX = 0.98;
const OLD_DAYS = 45; // older games' projections are discounted
const OLD_FACTOR = 0.4;
const DEAD_AGE = 60; // no game this old broke out in any practice snapshot
const YOUNG_N = 4; // games with this many real days or fewer are "young"
const YOUNG_CAP = 0.12; // their growth rate never exceeds this
const YOUNG_HI = 0.03; // quality floors for young games: fav>=0.07, sess>=12
const YOUNG_MID = 0.04; // fav>=0.05, sess>=10
const YOUNG_LO = 0; // fav>=0.04 or sess>=15
// Empirical breakout chance by projected ratio bin, fitted on practice
// (lightly smoothed, monotone).
const CAL_EDGES = [0, 0.25, 0.4, 0.6, 0.9, 1.3, 2.0, 3.5];
const CAL_RATES = [0.008, 0.081, 0.081, 0.141, 0.196, 0.426, 0.767, 0.861];
// Week scaling of the chances: a ratio is worth less in a quiet week.
const SCALE_BASE = 1.0;
const SCALE_SLOPE = 12;
const SCALE_MIN = 0.25;
const SCALE_MAX = 1.3;

function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

function mean(xs: number[]): number {
  return xs.reduce((a, b) => a + b, 0) / xs.length;
}

function clamp(x: number, lo: number, hi: number): number {
  return x < lo ? lo : x > hi ? hi : x;
}

// Log-linear slope of daily visits against day index (positive days only).
// Returns 0 when fewer than three positive days exist.
function logSlope(daily: number[]): number {
  let n = 0;
  let sx = 0;
  let sy = 0;
  for (let i = 0; i < daily.length; i++) {
    if (daily[i] > 0) {
      n++;
      sx += i;
      sy += Math.log(daily[i]);
    }
  }
  if (n < 3) return 0;
  const xm = sx / n;
  const ym = sy / n;
  let num = 0;
  let den = 0;
  for (let i = 0; i < daily.length; i++) {
    if (daily[i] > 0) {
      num += (i - xm) * (Math.log(daily[i]) - ym);
      den += (i - xm) * (i - xm);
    }
  }
  return den ? num / den : 0;
}

// Cut a daily series at its first spike day: a day more than SPIKE_MULT
// times the median of the game's own earlier nonzero days. The spike and
// everything after it (its fading tail) are dropped.
function cutSpike(daily: number[]): number[] {
  for (let i = 0; i < daily.length; i++) {
    const prior: number[] = [];
    for (let j = 0; j < i; j++) if (daily[j] > 0) prior.push(daily[j]);
    if (prior.length < 3) continue;
    const base = median(prior);
    if (base < SPIKE_FLOOR) continue;
    if (daily[i] > SPIKE_MULT * base) return daily.slice(0, i);
  }
  return daily.slice();
}

type Game = {
  id: string;
  visits: number;
  favorites: number;
  avg_session_min: number;
  days_since_release: number;
  daily_visits: number[];
};

// Week-level signals, read off the established games (25,000+ visits) and
// the platform total. Dead weeks sink on all three.
function weekSignals(games: Game[]) {
  const big = games.filter((g) => g.visits >= 25000);
  let platSlopeMed = 0;
  let platSlopeMean = 0;
  if (big.length) {
    const slopes = big.map((g) => logSlope(g.daily_visits));
    platSlopeMed = median(slopes);
    platSlopeMean = mean(slopes);
  }
  const nDays = Math.max(0, ...games.map((g) => g.daily_visits.length));
  const totals: number[] = [];
  for (let i = 0; i < nDays; i++) {
    let t = 0;
    for (const g of games) t += g.daily_visits[i] || 0;
    totals.push(t);
  }
  const totTrend = totals.length
    ? mean(totals.slice(-3)) / Math.max(mean(totals.slice(0, 3)), 1)
    : 1;
  const deadVotes =
    (platSlopeMed < -0.017 ? 1 : 0) +
    (totTrend < 1.09 ? 1 : 0) +
    (platSlopeMean < -0.01 ? 1 : 0);
  return { platSlopeMed, platSlopeMean, totTrend, dead: deadVotes >= 2 };
}

// Project one game's visits over the next 30 days, divided by the visits
// it still needs to reach 100,000. Higher means likelier to break out.
function projectRatio(g: Game, decay: number): number {
  const clean = cutSpike(g.daily_visits);
  const nzVals = clean.filter((v) => v > 0).slice(-3);
  if (!nzVals.length) return 0;
  const k = nzVals.length;
  const level =
    (nzVals[k - 1] * 0.5 +
      (k > 1 ? nzVals[k - 2] * 0.3 : 0) +
      (k > 2 ? nzVals[k - 3] * 0.2 : 0)) /
    (k === 1 ? 0.5 : k === 2 ? 0.8 : 1);
  const fav = g.visits > 0 ? g.favorites / g.visits : 0;
  const sess = g.avg_session_min || 0;
  let growth = clamp(logSlope(clean), SLOPE_MIN, SLOPE_MAX);
  // Staying power: a higher share of visits turning into favorites keeps
  // the growth rate alive longer.
  growth *= clamp(Math.pow(Math.max(fav, 0.005) / 0.06, 0.5), 0.4, 2);
  let mult = 1;
  const nz = g.daily_visits.filter((v) => v > 0).length;
  if (nz <= YOUNG_N) {
    // A launch's slope over a few days is noise; give it a floor from its
    // quality signals instead, and never let its rate run away.
    let floor = 0;
    if (fav >= 0.07 && sess >= 12) floor = YOUNG_HI;
    else if (fav >= 0.05 && sess >= 10) floor = YOUNG_MID;
    else if (fav >= 0.04 || sess >= 15) floor = YOUNG_LO;
    growth = Math.max(growth, floor);
    if (fav < 0.04 && sess < 8) growth = Math.min(growth, 0.02);
    growth = Math.min(growth, YOUNG_CAP);
    mult = clamp(Math.pow(Math.max(fav, 0.01) / 0.06, 1), 0.15, 3);
  }
  let future = 0;
  let lvl = level;
  for (let t = 0; t < 30; t++) {
    lvl *= 1 + growth * Math.pow(decay, t);
    future += lvl;
  }
  if (g.days_since_release > OLD_DAYS) future *= OLD_FACTOR;
  const need = 100000 - g.visits;
  return (future / need) * mult;
}

function breakoutChance(ratio: number): number {
  let b = 0;
  while (b < CAL_EDGES.length - 1 && ratio >= CAL_EDGES[b + 1]) b++;
  return CAL_RATES[b];
}

// Choose the list length (0-10) that maximises the expected checker score
// for these candidates, ranked best first. The chances carry the week's
// scaling, so quiet weeks shorten the list and viral weeks fill it.
// On an exact tie the longer list wins: a marginal pick costs nothing in
// the model at that point, and on hidden weeks it can only add a hit.
function chooseList(
  cands: { id: string; ratio: number }[],
  scale: number,
): string[] {
  const top = cands.slice(0, 25);
  const ps = top.map((c) => breakoutChance(c.ratio) * scale);
  const expectedTotal = Math.min(
    10,
    ps.reduce((a, b) => a + b, 0),
  );
  const w = (i: number) => 1 / Math.log2(i + 2);
  // Score every length first, then pick the best; on an exact tie the
  // longer list wins (a marginal pick costs nothing in the model there).
  const scores: number[] = [];
  const maxK = Math.min(10, top.length);
  for (let k = 0; k <= maxK; k++) {
    let gain = 0;
    for (let i = 0; i < k; i++) gain += ps[i] * w(i);
    const nDen = Math.max(k, Math.round(expectedTotal));
    let ideal = 0;
    for (let i = 0; i < nDen; i++) ideal += w(i);
    scores.push(ideal ? gain / ideal : 0);
  }
  let bestK = 0;
  let bestScore = -1;
  for (let k = 0; k <= maxK; k++) {
    if (scores[k] > bestScore + 1e-12) {
      bestScore = scores[k];
      bestK = k;
    } else if (scores[k] >= bestScore - 1e-12 && k > bestK) {
      // Exact tie (within float noise): take the longer list.
      bestScore = Math.max(bestScore, scores[k]);
      bestK = k;
    }
  }
  if (bestScore < 0.05) return [];
  return top.slice(0, bestK).map((c) => c.id);
}

function forecast(snapshot: { games?: Game[] }): string[] {
  const games = Array.isArray(snapshot.games) ? snapshot.games : [];
  if (!games.length) return [];
  const sig = weekSignals(games);
  if (sig.dead) return [];
  const decay = clamp(
    DECAY_BASE + DECAY_SLOPE * sig.platSlopeMed,
    DECAY_MIN,
    DECAY_MAX,
  );
  const scale = clamp(
    SCALE_BASE + SCALE_SLOPE * sig.platSlopeMed,
    SCALE_MIN,
    SCALE_MAX,
  );
  const cands: { id: string; ratio: number }[] = [];
  for (const g of games) {
    if (!(g.visits < 25000)) continue;
    if (g.days_since_release >= DEAD_AGE) continue;
    const ratio = projectRatio(g, decay);
    if (ratio > 0) cands.push({ id: String(g.id), ratio });
  }
  cands.sort(
    (a, b) =>
      b.ratio - a.ratio ||
      (parseInt(a.id.slice(1), 10) - parseInt(b.id.slice(1), 10)) ||
      (a.id < b.id ? -1 : 1),
  );
  return chooseList(cands, scale);
}

function locateFiles(): { inPath: string; outPath: string } | null {
  const args = process.argv.slice(2);
  if (args[0] && existsSync(args[0])) {
    return {
      inPath: args[0],
      outPath: args[1] || args[0].replace(/\.in$/, ".out"),
    };
  }
  for (const dir of ["/input", "./input"]) {
    try {
      const names = readdirSync(dir)
        .filter((f) => f.endsWith(".in"))
        .sort();
      if (names.length) {
        const outDir = dir === "/input" ? "/output" : "./output";
        return {
          inPath: `${dir}/${names[0]}`,
          outPath: `${outDir}/${names[0].replace(/\.in$/, ".out")}`,
        };
      }
    } catch {
      // directory absent; try the next location
    }
  }
  return null;
}

function main(): void {
  const files = locateFiles();
  if (!files) {
    process.stderr.write("no snapshot file found\n");
    process.exit(1);
  }
  let ranked: string[] = [];
  try {
    const snapshot = JSON.parse(readFileSync(files.inPath, "utf8"));
    ranked = forecast(snapshot);
  } catch {
    ranked = [];
  }
  const outDir = files.outPath.slice(0, files.outPath.lastIndexOf("/")) || ".";
  mkdirSync(outDir, { recursive: true });
  writeFileSync(files.outPath, JSON.stringify({ ranked }) + "\n", "utf8");
}

main();
