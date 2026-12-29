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

## Builds

`main` = the base commit, `fix` = the base plus this change, `rel` = v1.4.324, reported only. All three built here in one way and packed like a release, without the bundled browser tool: the last run had that tool in `main` and `fix` but not in `rel`, which made starts look slower than v1.4.324 than they are.

Quiet and busy jobs run three copies each of `main` and `fix` plus one `rel`; speed jobs one `fix`, one `rel` and two copies of `main`. Every copy has its own files, order is random every round.

## Jobs per group (serve and SSH, x64 and arm64)

| Kind  | Jobs | Rounds each | Rows                                                              |
| ----- | ---- | ----------- | ----------------------------------------------------------------- |
| speed | 14   | 40          | typing, output, starts, memory after start and after work         |
| quiet | 10   | 6           | memory after 5 quiet minutes, and after work plus 5 quiet minutes |
| busy  | 24   | 10          | mean memory of minutes 4 to 15 of steady work                     |

## Judged: `fix` against `main`

Per job: value of a build in a round = its copy (speed), the median of its 3 copies (quiet) or their mean (busy). The paired difference per round, then its median over the rounds (busy: mean). Over the jobs: mean and **two-sided** 95% interval (Student's t). RULE2 used the one-sided bound, so this is stricter. **A row passes only if the upper end is below its limit. Anything else is not passed; there is no "no answer" any more.**

| Row                                                                                                                                            | Limit, unchanged from RULE2                                   |
| ---------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| Typing beside a flood                                                                                                                          | +0.5 ms                                                       |
| 50 MB of output                                                                                                                                | +1%                                                           |
| First start                                                                                                                                    | +2%                                                           |
| Later start                                                                                                                                    | +3%                                                           |
| Server and daemon memory, each: 8 s after a first start, 8 s after a later start, 5 quiet minutes, after work, work plus 5 quiet minutes, busy | +2% or +2 MB, the larger; 2% of the lower of `main` and `rel` |

RULE2 left busy server memory on serve arm64 unjudged and let some busy rows end without an answer. Here all are judged.

**The gain must be shown, in all four groups:** server memory 8 s after a first start, 8 s after a later start, and after work is lower than main, with the whole interval below zero.

**Provably worse:** a row also fails if `fix` is worse than main with a 99.93% interval above zero, even inside its limit. That is 95% spread over the 72 judged rows. RULE2 used 95% for each row, which would fail a change without any effect about four times out of five. Every row that is worse at 95% is listed in the text of the change.

**Control:** identical copies of a build against each other. A row is not passed if the control's 95% interval excludes zero and its mean is above half the limit. RULE2 asked for the control's interval to fit inside the limit; the main test now has to do that itself.

**Hidden states:** with 3 copies a server that stays far above the others can vanish in the median. So the share of quiet readings more than 50 MB above the build's median is counted for `main` and `fix`; `fix` fails if its share is higher with p < 0.01 (Fisher's exact test, per group).

**Result:** all rows in all four groups pass and the gain is shown, or the change has not passed.

## Reported, not deciding

`fix` and `main` against v1.4.324 on every row, side by side.

## Can it decide?

Simulated from the spread of run 52314815950 (`sizing3.py`, output in `sizing3.txt`), for a change with no effect at all:

- 5 quiet minutes: 10 jobs of 3 rounds with one copy left ±1.2 to ±3.4 MB. With three copies, 10 jobs and 6 rounds: 98% or more in every group.
- Work plus 5 quiet minutes: 96% or more. Some servers are still 100 MB higher there at times, which one copy cannot average out.
- Busy daemon memory is the hardest row (limit 2 MB, single differences spread by 10 to 12 MB): 94 to 98% per group with 24 jobs of 10 rounds, so about 87% for all four.
- Busy server memory only passes because the change lowers it (before: by 21 to 25 MB on serve, 40 to 44 MB over SSH); without that gain, SSH would not be decided.
- Speed rows keep the 14 jobs of 40 rounds, whose two-sided upper ends were at most +0.34 ms, +0.70%, +0.69% and +0.97% last time.

## Discipline

One run. No early looks, one judgement after all jobs have ended. A lost job is repeated once, and only if it left no data. No second run for a better number, no added jobs. A trial before it uses two copies of `main` only and looks at the shape of the data.
