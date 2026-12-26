# Pass rule for the arm64 Bun server, second attempt

Written before any result of this harness exists. Synthetic data only. Terminal daemon on Node in every arm, as on a real host.

## What was wrong with the first attempt

It started each server once per 75-minute job and counted every round as an independent sample. Its own files show that two identical servers keep a fixed difference for as long as they run. Spread of the per-job `nodeB - nodeA` medians, against what the noise inside a job predicts:

| Row                    | Spread between jobs | Predicted |
| ---------------------- | ------------------- | --------- |
| Typing in a flood, p50 | 0.35 ms             | 0.13 ms   |
| Ctrl+C, p50            | 0.62 ms             | 0.38 ms   |
| 10 MB plain output     | 19.9 ms             | 6.2 ms    |

So 1,320 rounds held 12 samples of that difference, and the interval was too narrow. More rounds could not fix it.

**Change:** every round starts every server afresh, in random order. A round is now the independent unit that the old statistic assumed. Margins, statistic and interval level are the same as before. Because real servers run for days, each round first gives every server the same unmeasured warm-up (20 MB plain and 10 MB agent-shaped output), so Node's compiler is not caught cold.

## Arms

`nodeA`, `nodeB` (identical), `bun` (main), `bunkw` (main plus #82799). All up together, one active at a time, random order for each operation.

## Statistic (unchanged)

p50 rows and output times: median over rounds of the paired difference. p95 rows: difference of the p95 of all samples pooled. 95% interval: bootstrap over whole rounds within each job. Bun arms are compared with the mean of `nodeA` and `nodeB`.

## Control rows

| Row                          | Margin                        |
| ---------------------------- | ----------------------------- |
| Typing in a flood, p50 / p95 | 5 ms / 10 ms or 10% if larger |
| Ctrl+C in a flood, p50 / p95 | 5 ms / 10 ms or 10% if larger |
| 50 MB plain output           | 5%                            |
| 5 MB colour output           | 5%                            |
| 4.7 MB agent-shaped output   | 5%                            |
| Prompt detection, p50        | 25 ms                         |

1. **The control must pass.** On every control row the `nodeB - nodeA` interval includes 0 and stays inside the margin both ways. If not, the same number of rounds is added once, with the same programs, and everything is pooled. Still not: arm64 is not proven, and the work stops there.

   With eight rows at 95%, a perfect rig fails this by bad luck up to about one time in three. The one doubling is the only answer to that.

2. **A Bun arm passes** if, on every control row, the upper end of its interval is within the margin and the lower end is at most 1 ms (1% for output, 5 ms for detection).
3. **Also required of a Bun arm:**
   - server CPU for the 50 MB and agent-shaped output: upper end within 5%, lower end at most 1%
   - start-up, first and again: upper end within 10%
   - private memory idle, after the work, and at its peak: upper end at or below Node
   - every dialog recognised, with the same reason as Node
   - no failed operation that Node does not also have
4. **Which arm ships.** `bun` if it passes. #82799 is **needed** only if `bun` does not pass and `bunkw` does. If both pass, it is optional, and its measured benefit is reported.

Quiet typing is reported without a gate. Anything where Bun is slower or larger than Node is listed.

## Size

12 runners, 150 minutes each. Failed rounds are listed and count against no arm unless one server caused them.
