# Start-up trim (#88510), third rule: judged against its own base

**Draft until the base is known.** Written before any build or number of this run. It becomes final, in its own commit, once #89158 and #89457 are in main and the branch is rebased; only the two commit ids are filled in then.

## The earlier failure, and why the comparison changes

Run 52314815950 was judged once by RULE2 and **failed in 3 of 4 groups**. Every failed row was server memory against v1.4.324:

| Group     | Row                   | Result  | At most | Limit |
| --------- | --------------------- | ------- | ------- | ----- |
| serve x64 | 5 quiet minutes       | +1.8 MB | +3.72   | 3.7   |
| SSH arm64 | 5 quiet minutes       | +3.4 MB | +6.7    | 3.9   |
| SSH arm64 | work, 5 quiet minutes | +4.5 MB | +5.8    | 4.5   |
| SSH x64   | work, 5 quiet minutes | +3.2 MB | +5.1    | 4.4   |

Against main, no row of that run was provably worse. Main itself had grown by 1 to 5 MB since v1.4.324; run 52409034180 shows that this follows the size of the server program, which grew with other features. The question for this change is whether **it** makes anything worse, so it is now judged against the main it is built on. This was decided after the failed result was known. The change's text must state the old failure next to the new result.

**Do the other new points rescue the old failure? No.** Only the comparison with main instead of v1.4.324 removes those four rows.

- Leaving out busy daemon memory changes nothing there: that row had no answer in all four groups and did not block. It could not even have been left out, because the daemon programs of `main` and `fix` were not the same (31 bytes longer in `fix`).
- The new "provably worse" level and the guard change nothing there: no row was worse than main at 95%, in any group.
- Judged against main by this rule, the old readings would **still not pass**: the upper ends of server memory (+4.9 of 4.6 MB) and daemon memory (+2.09 of 2 MB) after work plus 5 quiet minutes on serve x64 are outside their limits, and some controls miss theirs. The old run was too small for this rule.

## Builds

`main` = the base commit, `fix` = the base plus this change, `rel` = v1.4.324, reported only. All three built here in one way and packed like a release, without the bundled browser tool: the last run had that tool in `main` and `fix` but not in `rel`, which made starts look slower than v1.4.324 than they are.

Busy jobs run three copies each of `main` and `fix` plus one `rel`. Quiet jobs run the same and three more copies of `main` for the control. Speed jobs run one `fix`, one `rel` and two copies of `main`. Every copy has its own files, order is random every round.

## Jobs per group (serve and SSH, x64 and arm64)

| Kind  | Jobs                  | Rounds each | Rows                                                              |
| ----- | --------------------- | ----------- | ----------------------------------------------------------------- |
| speed | 20                    | 40          | typing, output, starts, memory after start and after work         |
| quiet | 12                    | 10          | memory after 5 quiet minutes, and after work plus 5 quiet minutes |
| busy  | 20, on serve arm64 36 | 8           | mean memory of minutes 4 to 15 of steady work                     |

At most 16 jobs at once, fewer while checks of pull requests wait.

## Is the terminal daemon the same program?

Busy daemon memory needs far more jobs than anything else, and this change is not meant to touch the daemon. The row is left out of the judged ones **only if this is proven for the packages that are measured**, on x64 and arm64, before the counted run:

1. The daemon program and every file the daemon opens from its package (listed with a system call trace of both builds) are byte-identical between `main` and `fix`. Native addons, the terminal host and the Node runtime are included.
2. The arguments and the environment the server gives the daemon are the same, read from the running processes. Only these are replaced before comparing: the package's folder, whose name carries the version, the profile's folder, and ids, ports and tokens that are new on every start of one build too (two starts of `main` show which).

The SHA-256 of each file is taken again from the copies in every measuring job and stored with the result. Any difference, also in one job, and the row is judged at its 2 MB limit. If it is the same, the row is only reported, from the busy jobs that run anyway for the server.

The decision and the resulting number of judged rows are committed before the counted run. If the row has to be judged, the sizes above are not enough (see the last section) and new ones are committed first.

## Judged: `fix` against `main`

Per job: value of a build in a round = its copy (speed), the median of its 3 copies (quiet) or their mean (busy). The paired difference per round, then its median over the rounds (busy: mean). Over the jobs: mean and **two-sided** 95% interval (Student's t). RULE2 used the one-sided bound, so this is stricter. **A row passes only if the upper end is below its limit. Anything else is not passed; there is no "no answer" any more.**

| Row                                                                                                                                                                                     | Limit, unchanged from RULE2                                   |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| Typing beside a flood                                                                                                                                                                   | +0.5 ms                                                       |
| 50 MB of output                                                                                                                                                                         | +1%                                                           |
| First start                                                                                                                                                                             | +2%                                                           |
| Later start                                                                                                                                                                             | +3%                                                           |
| Server and daemon memory, each: 8 s after a first start, 8 s after a later start, 5 quiet minutes, after work, work plus 5 quiet minutes, busy (daemon: unless proven the same program) | +2% or +2 MB, the larger; 2% of the lower of `main` and `rel` |

These are 16 rows per group, 15 without busy daemon memory. RULE2 left busy server memory on serve arm64 unjudged and let some busy rows end without an answer. Here all are judged.

**The gain must be shown, in all four groups:** server memory 8 s after a first start, 8 s after a later start, and after work is lower than main, with the whole interval below zero.

**Provably worse,** even inside the limit. "Worse at 95%" means the whole two-sided 95% interval is above zero. The change fails if

1. a row is worse with an interval that is corrected for the number of judged rows: chance of a false alarm 5% over all of them together, so 0.05 / 60 on the worse side of each row, a two-sided 99.83% interval (64 rows: 99.84%); or
2. **guard:** the same row is worse at 95% in two or more of the four groups.

Every single row that is worse at 95% is listed in the text of the change. RULE2 failed on one such row; a change without any effect would have failed that about four times out of five.

**Control,** as in RULE2: identical copies of `main` against each other, by the same calculation as the row itself (quiet: the median of the three further copies against the median of the first three; busy: one copy against the mean of the other two; speed: one copy against the other). The mean without its sign plus the one-sided 95% margin must be under the row's limit. Otherwise the row is not passed.

**Hidden states:** with 3 copies a server that stays far above the others can vanish in the median. So the share of quiet readings more than 50 MB above the build's median is counted for `main` and `fix`; `fix` fails if its share is higher with p < 0.01 (Fisher's exact test, per group).

**Result:** all rows in all four groups pass and the gain is shown, or the change has not passed.

## Reported, not deciding

`fix` and `main` against v1.4.324 on every row, side by side.

## Can it decide?

With busy daemon memory left out. Whole runs simulated from the readings of run 52314815950 (`sizing3.py`, output in `sizing3.txt`), for a change that makes nothing worse and lowers memory as it did then:

| All rows and groups together         | Chance to pass |
| ------------------------------------ | -------------- |
| Limits                               | 97%            |
| Controls                             | 97%            |
| Corrected level for "provably worse" | 95%            |
| Guard                                | 96%            |
| **Corrected level and guard**        | **91%**        |
| **The whole rule**                   | **86%**        |

- So a harmless change still fails about one time in seven. Most of that is the price of the two "provably worse" checks, and more jobs do not lower it.
- **Readings that stay high for a whole job** were seen in the servers of another comparison (run 52392974913): one copy of main held 120 MB more in 17 of 20 rounds. The cause was that harness. It killed servers before Node had saved its compile cache, so they kept starting without it, and every such copy turned normal once the cache was there. This harness waits and keeps a copy of the cache; in runs 52314815950 and 52409034180 all 8,992 later starts had it. A later start without a saved cache now ends the job as failed.
- **Another kind stays:** after work, 8 of 240 readings on serve were still about 100 MB higher 5 minutes later. They fit best with little clustering (correlation 0.05 to 0.1 within a job or a copy); a copy that stays high for a whole job does not fit them. `sticky3.py` repeats the row with that clustering and with the strongest the data allow (0.35 to 0.45). Row and control together pass in 99% or more with the best fit, and in 82 to 96% with the strongest. With one copy against one as the control, the strongest clustering left 40 to 54%, and more jobs did not help. That is why the control has three copies too.
- With busy daemon memory judged, 48 busy jobs of 10 rounds per group would pass only 37% of the time. That row would need another size.
- The first draft gave better figures for that row (94 to 98% per group). It drew every copy on its own; the simulation now keeps readings of one machine and round together, as they were measured.

## Cost

About 475 machine hours, 30 hours at 16 jobs at once: speed 130 (80 jobs), quiet 130 (48 jobs), busy 210 (96 jobs, 80 of these hours for the 36 on serve arm64).

## Discipline

One run. No early looks, one judgement after all jobs have ended. A lost job is repeated once, and only if it left no data. No second run for a better number, no added jobs. A trial before it uses two copies of `main` only and looks at the shape of the data.
