[![Undervisited Radar](https://make.fun/badge/u-janzen-madsen-2-undervisited-radar-rank-the-next-3384a9d4.svg)](https://make.fun/bounty/u-janzen-madsen-2-undervisited-radar-rank-the-next-3384a9d4?utm_source=github&utm_medium=readme&utm_campaign=u-janzen-madsen-2-undervisited-radar-rank-the-next-3384a9d4)
[![Rank](https://make.fun/badge/u-janzen-madsen-2-undervisited-radar-rank-the-next-3384a9d4/elpablo61/undervisited-radar-v3/rank.svg)](https://make.fun/bounty/u-janzen-madsen-2-undervisited-radar-rank-the-next-3384a9d4?utm_source=github&utm_medium=readme&utm_campaign=u-janzen-madsen-2-undervisited-radar-rank-the-next-3384a9d4)
[![Reward](https://make.fun/badge/u-janzen-madsen-2-undervisited-radar-rank-the-next-3384a9d4/elpablo61/undervisited-radar-v3/reward.svg)](https://make.fun/bounty/u-janzen-madsen-2-undervisited-radar-rank-the-next-3384a9d4?utm_source=github&utm_medium=readme&utm_campaign=u-janzen-madsen-2-undervisited-radar-rank-the-next-3384a9d4)

# Undervisited Radar v3

A trend-extrapolation forecaster for the make.fun bounty
**Undervisited Radar: Rank the Next Roblox Breakout** ($500).
It reads one snapshot (`/input/<id>.in`) and writes a ranked shortlist of at
most 10 eligible games (under 25,000 visits) most likely to pass 100,000
visits within 30 days, likeliest first, to `/output/<id>.out`.

## How it works

1. **Spike cut.** A day more than 12x the game's own earlier median is a
   one-day spike: the series is cut there, so the spike and its fading tail
   never inflate the level or the growth rate.
2. **30-day projection.** Recent level (last three real days, newest weighted
   most) compounded forward at the fitted log-linear daily growth rate,
   scaled by the favorites ratio, with growth decaying a little each day.
   The decay follows the week itself — in a viral week the platform drifts
   up, so growth persists longer. Very young games (four or fewer real days)
   get a quality-based growth floor instead of their noisy slope, capped so
   a steep three-day ramp cannot explode the forecast.
3. **Honest calibration + week-scaled chances.** Each candidate's projected
   visits-over-need ratio maps to the practice snapshots' own empirical
   breakout rate per ratio bin — v2's table overstated the middle bins (0.36
   claimed vs 0.11 measured for ratios 0.6–0.9). Every chance is then scaled
   by the week's drift (`1 + 12 × platform slope`), because the same ratio
   means less in a quiet week than in a viral one.
4. **List length by expected score.** The length (0–10) is the one that
   maximises the expected checker score under those chances, so quiet weeks
   answer with short lists (2–3) and viral weeks with full 10-game lists.
   On an exact tie the longer list wins.
5. **Age gate.** No game aged 60+ days broke out in any practice snapshot
   (0/735), so such games are excluded outright.
6. **Dead week.** When the established games' growth and the platform total
   are both falling, the answer is an empty list.

Pure arithmetic, no randomness, no network: the same input always yields the
same bytes, in ~0.25 s per snapshot.

## The p04 question, investigated

v2 scored 0.64 on practice week p04 with a 5-pick list; v3 scores 0.51
with 4 picks — the cut 5th pick is a hit. That looks like a bug, but it is
the model's honest call, and forcing the pick back loses more than it
gains. Three candidate fixes were built and graded on all 13 practice
cases in this session: a near-tie list extension (best 9.95/13), a
Poisson-binomial denominator that averages over the uncertain breakout
count (10.08/13), and a tail-inclusive expected breakout count (its
estimate is worse than the top-25 sum: mean error 1.50 vs 1.09). Every
rule that takes p04's 5th pick also takes misses in p01/p02/p05. The
cut stays; the optimiser stays evidence-driven.

## Practice results (kit checker, bar 0.4)

| case | score | case | score | case | score |
| ---- | ----- | ---- | ----- | ---- | ----- |
| ex1  | 1.00  | p05  | 0.64  | p09  | 0.82  |
| p01  | 0.61  | p06  | 0.69  | p10  | 1.00  |
| p02  | 0.61  | p07  | 0.78  | p11  | 1.00  |
| p03  | 0.77  | p08  | 0.94  | p12  | 1.00  |
| p04  | 0.51  |      |       |      |       |

13/13 pass at 0.4 (score sum 10.37/13); 9/9 breakout weeks pass at 0.2
and 0.4, 8/9 at 0.6; 3/3 dead weeks answered empty. v2 scored 9.94/13
with 6/9 at 0.6.

## Run

```sh
node main.ts            # reads /input/<id>.in, writes /output/<id>.out
node main.ts in.json out.json   # explicit paths also work
```

Requires Node.js 22. No dependencies.
