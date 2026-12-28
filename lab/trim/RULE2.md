# Start-up trim without any malloc setting, second judged run

Written before any counted number. One run. Row noise is taken from the first run's identical copies.

**Builds:** `rel` = published v1.4.324, `same` = a copy of it (control), `main` = the commit the branch sits on, `fix` = the branch. Each from its own files, started by its own version's launch code.

**Groups:** ssh-node and serve-node, x64 and arm64, 10 jobs each. Per job 12 speed rounds, 3 rest rounds, 5 busy rounds of 15 minutes. Not Bun: this version changes nothing a Bun server or its daemon runs.

**Statistic:** per job the median paired difference over rounds (busy: the mean), then the one-sided 95% upper bound over the 10 jobs (Student's t). Busy memory is the mean of minutes 4 to 15 of a round, not single snapshots, which swing by 50 to 100 MB with garbage collection.

**A. `fix` against `main`, judged. This decides whether the PR slows anything down.**

| Row                                  | Limit                                          | Before |
| ------------------------------------ | ---------------------------------------------- | ------ |
| Typing beside a flood                | +0.5 ms                                        | +1 ms  |
| 50 MB of output                      | +1%                                            | +2%    |
| First start                          | +2%                                            | +3%    |
| Later start                          | +3%                                            | +3%    |
| Server and daemon memory, serve-node | +2% or +2 MB, the larger, at every point below | same   |

Also needed for the claims: serve-node server memory after the first and after a later start below main's (upper bound under 0), and ssh-node typing faster than main's (two-sided 95% interval under 0).

**B. `fix` against `v1.4.324`, judged: memory only.** Server and daemon, limit +2% or +2 MB, the larger: 8 s after a first start, 8 s after a later start, after 5 quiet minutes, after work with 32 terminals, after that work plus 5 quiet minutes, and busy.

**C. Reported, not judged:** `main` against `v1.4.324` and `fix` against `v1.4.324` on typing, output and starts, side by side, so that main's own slowdown is visible and is neither blamed on nor hidden by this change. ssh-node memory against main, which goes up.

**No answer:** a row whose control (absolute mean plus its margin) is not under the same limit; a missing job, round or number voids the group. In A the control is the same pair, `same` against `rel`.

**Known beforehand:**

- Busy server memory needs about 35 rounds (ssh x64), 45 (serve x64) and 60 (ssh arm64); 50 are run, so ssh arm64 may stay without an answer.
- Busy server memory on serve arm64 needs about 300 rounds. It is **not judged**, only reported.
- Server memory after work plus 5 quiet minutes on serve-node: 4 of 48 readings in the first run (`rel` and `main`, not `fix`) were still at about 360 MB instead of 230 to 250. The median of a job's 3 rounds absorbs one such reading; how often each build does it is reported.
