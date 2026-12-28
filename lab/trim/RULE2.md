# Start-up trim without any malloc setting, second judged run

Written before any counted number. One run. Row noise is taken from the first run's identical copies.

**Builds:** `rel` = published v1.4.324, `same` = a copy of it (control), `main` = main with #89305, which took the malloc setting out of the SSH launch, `fix` = the branch rebased onto it: only the start-up trim. The commits are in `scratch-trim-build.yml`. Each from its own files, started by its own version's launch code. All four launch SSH servers with the same command.

**Groups:** ssh-node and serve-node, x64 and arm64, 14 speed jobs of 40 rounds and 10 memory jobs of 3 rest rounds plus 5 busy rounds of 15 minutes, each. Not Bun: this version changes nothing a Bun server or its daemon runs.

**Statistic:** per job the median paired difference over rounds (busy: the mean), then the one-sided 95% upper bound over the jobs (Student's t). Busy memory is the mean of minutes 4 to 15 of a round, not single snapshots, which swing by 50 to 100 MB with garbage collection.

**A. `fix` against `main`, judged. This decides whether the PR slows anything down.**

| Row                                  | Limit                                          | Before |
| ------------------------------------ | ---------------------------------------------- | ------ |
| Typing beside a flood                | +0.5 ms                                        | +1 ms  |
| 50 MB of output                      | +1%                                            | +2%    |
| First start                          | +2%                                            | +3%    |
| Later start                          | +3%                                            | +3%    |
| Server and daemon memory, everywhere | +2% or +2 MB, the larger, at every point below | same   |

Also needed for the claim: server memory after the first and after a later start below main's in every group (upper bound under 0). No claim about typing is made any more: the change leaves it alone.

**B. `fix` against `v1.4.324`, judged: memory only.** Server and daemon, limit +2% or +2 MB, the larger: 8 s after a first start, 8 s after a later start, after 5 quiet minutes, after work with 32 terminals, after that work plus 5 quiet minutes, and busy.

**C. Reported, not judged:** `main` against `v1.4.324` and `fix` against `v1.4.324` on typing, output and starts, side by side, so that main's own slowdown is visible and is neither blamed on nor hidden by this change.

**Files:** every build, also the control, is copied to disk the same way and read once before the start. In the first run the control was a `cp` of an unpacked archive and started 1 to 2% faster than its original.

**No answer:** a row whose control (absolute mean plus its margin) is not under the same limit; a missing job, round or number voids the group. In A the control is the same pair, `same` against `rel`.

**Known beforehand:**

- Busy server memory needs about 35 rounds (ssh x64), 45 (serve x64) and 60 (ssh arm64); 50 are run, so ssh arm64 may stay without an answer.
- The job count stays: SSH servers now run like `orca serve` ones, whose noise was already used for the estimate.
- Busy server memory on serve arm64 needs about 300 rounds. It is **not judged**, only reported.
- Server memory after work plus 5 quiet minutes on serve-node: 4 of 48 readings in the first run (`rel` and `main`, not `fix`) were still at about 360 MB instead of 230 to 250. The median of a job's 3 rounds absorbs one such reading; how often each build does it is reported.

**Can it decide?** Simulated from the first run's spread (fix against main, and the control) for a true difference of zero. With 10 jobs of 14 rounds: typing 15% (ssh arm64) to 95%, output 45% (serve x64) to 93%, first start 97% or more, later start 39% (serve x64) to 100%. So speed rows get 14 jobs of 40 rounds instead, about four times the data; expected 88% or more in every row.

**What blocks the merge:**

1. Any judged row that is not passed.
2. "No answer" on typing, output, first or later start against main, or on server memory after a first or later start: counts as not passed.
3. Any row, judged or only reported, where the change is provably worse than main (whole two-sided 95% interval on the bad side). No exceptions.
4. Speed against v1.4.324 blocks only through 3: if the change is provably worse than main.

"No answer" on busy memory for ssh-node arm64 or serve-node arm64 does not block, but the PR text says it was not shown. On any other row it is reported as no answer, and the maintainer decides.

**Discipline:** no early looks; one judgement after all jobs have ended; a lost job is repeated once, and only if it left no data. If main moves for a fix from the search for its slowdown, the comparison with `main` above stays valid and the move is reported.
