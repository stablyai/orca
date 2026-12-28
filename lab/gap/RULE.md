# What made main slower than v1.4.324

Written before any counted number.

**Question:** 50 MB of output took 2.4 to 3.8% longer and the terminal daemon used 2.7 to 4.5% more processor time on main `355b5c06623` than on v1.4.324. Which commits do that?

**Stage 1, ten servers side by side on one machine, each from its own files:**

| Arm      | Code                                                                    |
| -------- | ----------------------------------------------------------------------- |
| `relpub` | v1.4.324 as published (no Bun server for ARM exists)                    |
| `rel`    | v1.4.324, built here like all others                                    |
| `same`   | a copy of `rel`: the control                                            |
| `p100`   | 100 commits after the branch point of v1.4.324                          |
| `p281`   | the commit before #86051                                                |
| `p282`   | #86051                                                                  |
| `p282f`  | the same with #87558 (compiled Bun: identical to `p282`, a 2nd control) |
| `p716f`  | #86714 with #87558                                                      |
| `p1147f` | #87849 with #87558                                                      |
| `main`   | `ca105d5891d`, which contains #87558                                    |

#86051 does not revert cleanly from main (9 files conflict), so it is measured as the step from `p281` to `p282`.

**Run:** started directly, so no arm has the malloc setting that main uses over SSH; its cost is known from another run and is not part of this gap. Four groups: server on Node or Bun (daemon always on Node), x64 and arm64. 5 jobs each, 16 rounds, every round new servers in random order: warm-up, then 3 times 50 MB of output, arms in random order each time.

**Rows:** processor time of the daemon (main measure), of the server, and elapsed time, for the 50 MB. Per job the median over rounds of the paired difference in percent, then mean and two-sided 95% interval over the 5 jobs (Student's t).

**Decisions:**

1. The control (`same` against `rel`) must stay within 1% including its interval, or that row has no answer in that group.
2. The gap is `main` against `rel`. If its interval includes 0 there is no shown gap in that row and group.
3. A step between two neighbouring points is a suspect if the daemon's or server's processor time, or the elapsed time, changes by 0.5% or more with an interval that excludes 0, in either direction. A step that is one commit (`p281` to `p282`) names it. Other suspects are split in stage 2, with new runs only, until one commit is left.
4. With about 70 step rows, two or three false suspects are expected. So a commit counts as a cause only after a second, separate run shows it again.
5. Sum check, in a separate run: main with the named causes fixed or taken out against `rel`. Explained: within 1% including the interval. Otherwise the rest is reported as unexplained, with its size.

A missing job or round means no answer for that group. Limits do not change after this commit.

## Stage 2

Written after stage 1 was judged (run 52275057944) and before any number of stage 2.

Stage 1: with #87558 in main no gap to v1.4.324 is shown on Node (x64) and Bun (x64); a gap is left on Bun arm64 (daemon +0.95%, elapsed +1.6%); Node arm64 has no answer. Suspects: #87558 (faster), #86051 (faster), and a step of about +3% between #86714 and #87849 that is in all groups. In that range the only change to the code all groups share is #87055, which took back the gathering of output reads that #86051 had added to the terminal host.

| Arm           | Code                                                                       |
| ------------- | -------------------------------------------------------------------------- |
| `rel`, `same` | v1.4.324 and its copy                                                      |
| `p281`        | the commit before #86051                                                   |
| `p282fh`      | #86051 with #87558, but the terminal host of v1.4.324: only its other code |
| `p731f`       | the commit before #87055, with #87558                                      |
| `p732f`       | #87055, with #87558                                                        |
| `mainold`     | main just before #87558                                                    |
| `main`        | #87558                                                                     |
| `mainh`       | the same with the terminal host of v1.4.324                                |

5 jobs per group, 20 rounds, otherwise as in stage 1. Predictions, each two-sided 95% intervals on the daemon's processor time and elapsed time:

1. `p731f` to `p732f`: slower. Then #87055 is confirmed.
2. `mainold` to `main`: faster. Then #87558 is confirmed as the fix of that part.
3. `p281` to `p282fh`: what is left of #86051 with #87558 and without its host change. `main` against `mainh`: what is left of the host change.
4. Sum: `main` against `rel` within 1% including the interval, per group and row; otherwise the rest is unexplained and its size is reported.
