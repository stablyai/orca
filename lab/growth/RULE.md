# Growth trigger for the idle hand-back: pass rule

**Draft.** Written before any noise or judged number. The noise run (main against an identical copy of main) only fills in the limits and the number of jobs, by the recipe below. That is a commit of its own, before the first judged job.

`main` = ab07c10b25b, `fix` = 742a7ba1adc (main plus the trigger, managed server only), `same` = a copy of `main`. Node server only: the Bun server keeps 2 to 3 MB, so there is nothing to gain and the trigger never runs there (`lab/split/MEMORY.md`).

## Sessions

All arms run side by side on one machine, x64 and arm64, half as `orca serve`, half as SSH server. Real timers, 70 minutes: 4 minutes alone, connect and chat, quiet until minute 26, work, quiet until 48, quiet until 70.

| Shape    | Chat part                                                          | Work part                                                 |
| -------- | ------------------------------------------------------------------ | --------------------------------------------------------- |
| scripted | 4 terminals, 1 chat with 3 answers                                 | output in all terminals, terminals that come and go, chat |
| chats    | 4 terminals, 6 chats left open                                     | one more answer in each chat                              |
| steady   | as scripted, 2 answers, plus a log of 100 lines/s that never stops | as scripted                                               |
| many     | 20 workspaces with a terminal each, visited one by one             | output and a visit in all 20, chat                        |

- **memory** jobs: nothing else runs. Private memory of the server (and daemon) and processor time.
- **delay** jobs: the same session with a key and a request about every 0.3 s all the time.
- **overlap** jobs: `main` alone. After a chat with 3 answers and the work part, keys and requests run without a pause, and at a random moment the server either hands memory back (same call, also on another thread) or only notes the time. This measures one hand-back; it is the same for `main` and `fix`.

## Judged: `fix` against `main`, per shape and processor type

Per job the difference `fix` minus `main`; over the jobs the mean and the two-sided 95% interval. **A row passes only if the upper end is below its limit.**

1. Private memory of the server after the chat (minute 26), after work (48) and after the long idle (70).
2. Processor time of the server over the whole session.
3. Keys and requests of the whole session: p50, p99 and max.
4. The same for the daemon's private memory and processor time; its program is unchanged.
5. **Gain:** over all shapes together, on x64 and on arm64, private memory after the chat or after work is lower with the whole interval below zero. No gain, no change.
6. **Loop guard:** from the hand-back log of every session. In the last 22 idle minutes `fix` hands back at most once more than `main`. And every hand-back of `fix` has a reason: 48 MB of growth since 5 s after the last one, or 30 s of processor time.
7. **Overlap:** the slowest key and the slowest request overlapping a hand-back, against those overlapping a sham moment: p50, p99 and max over all moments, x64 and arm64 apart. The sham window is as long as the median hand-back.

`same` against `main`, by the same calculation, must pass every row as well; otherwise the row has not been answered and is not passed.

## Limits

Noise run: three identical copies of `main` per job, as many servers as in the judged run; each copy counts as `same` against the first.

Recipe, fixed now: the limit of a row is the two-sided 95% range of one job's `same` minus `main` in the noise run (Student's t, standard deviation of the shapes pooled per processor type). Memory never above 2% or 2 MB, the larger. For overlap: the 95% range of the difference between two random halves of the sham moments, for each of p50, p99 and max.

Number of jobs: so many that the interval is at most half the limit, from the same noise; between 4 and 12 per shape and processor type.

## Reported, not deciding

- Number of hand-backs per session, memory each returned, and how long each took.
- **How often a person could meet an overlapping delay:** extra hand-backs per hour of `fix`, times the length of one, times how much of the time a key or request is under way. For someone typing without a pause and for a normal session.

If only row 7 fails, the change has not passed; the result says how rare the case is, and the decision is not mine.

## Discipline

One run, no early looks, one judgement when all jobs have ended. A lost job is repeated once, and only if it left no data. No change of limits, rows or job numbers after the first judged job.
