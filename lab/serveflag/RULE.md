# Does the server cost or save anything with `--max-semi-space-size=8`?

Written before anything was measured. Not about #89382; that PR's results play no part.

Known beforehand: a code comment says about 30 MB less idle memory (Linux, never re-checked); released v1.4.327 passes the flag over SSH on macOS and Linux, and nowhere else.

## What is compared

Both sides are built from the same sources; only this PR differs. `off` = its parent on main, `same` = a second copy of `off`, `on` = the PR. The JavaScript is laid over the native files and Node of released v1.4.327. Each server starts its real way, and the harness stops if `on` lacks the flag or `off` has it.

| Row set | Runner       | Start                                                        | Jobs x rounds |
| ------- | ------------ | ------------------------------------------------------------ | ------------- |
| linux   | ubuntu-24.04 | `orca serve`                                                 | 4 x 12        |
| mac     | macos-15     | `orca serve` on the Node server (`ORCA_SERVE_RUNTIME=orcad`) | 3 x 12        |
| win     | windows-2025 | `orca serve`                                                 | 4 x 12        |
| win-ssh | windows-2025 | the command a desktop sends over SSH                         | 4 x 12        |

A round starts all three side by side, each with its own files and profile, and measures them in turns. The six orders take turns over the rounds and jobs, so each build is first, second and third equally often.

## Numbers, server process only

- `idle0`: 45 s after the last start. `idle1`: 240 s after all work. `peak`: highest value since the start. Linux: Pss, peak resident (`VmHWM`). macOS: physical footprint and its peak. Windows: private bytes and their peak.
- `output`: time until a client has 100 MB of one terminal's output. `cpu`: the server's processor time for it.
- A round in which a build dropped text during `output` gives that build no `output` and no `cpu`; at least three quarters of the rounds must have both, otherwise NO ANSWER.
- `delay50`, `delay95`: median and 95th percentile of 200 key presses echoed in one terminal while another floods.

One number per round: `on` against `off` as a difference of logarithms, in %. Mean and two-sided 95% t interval over all rounds.

## Verdicts

For each number of each row set:

- `same` must have its interval inside ±3%, otherwise NO ANSWER.
- passed: upper end at most +3%.
- COST: lower end above 0 and upper end above +3%.
- otherwise NO ANSWER.

A row set with a NO ANSWER is run once more, whole, with twice the rounds per job; that run alone decides its unanswered numbers. No third run and no wider limit. What is still unanswered is reported as such.

The saving is whatever `idle1` and `peak` show, in MB with the interval. If neither has its interval wholly below 0 in a row set, the flag has no shown use there and the PR text says so.

Every job counts, except one that ends without a finished counted round for a reason outside Orca; it is repeated once. A job that breaks later counts with its finished rounds. A wait that runs out with the end mark in neither text nor image counts against Orca until shown otherwise: stop and report.

## Dropped text

When a client confirms output too slowly, the server drops held text and sends a screen image. The flag must not cause more of that.

- Edge: at the end of each round, 40 blocks. In a block each build prints 10 MB while the client stands still at 6 MB, for the same time in all builds. `off` alone moves that time for the next block, 10 ms down after a drop and 10 ms up otherwise, so it drops about half the time on every machine. The six orders take turns. Number: share of floods with a drop per round, `on` minus `off`, in percentage points, mean and 95% t interval over all rounds.
- Control: `same` inside ±10 points and `off` between 30 and 70%, otherwise NO ANSWER.
- LOSS if the lower end is above 0. Passed if not and the upper end is at most +10 points. Otherwise NO ANSWER, run once more like the other numbers.
- Without a pause: rounds with a drop per build, warm-up included, over the whole row set. LOSS if so many or more in `on` had a chance below 2.5% with all builds equal.
- A LOSS in either means the PR doesn't merge.

## Starts and restarts

`starts.mjs` reads real command lines, pass or fail: `orca serve`, SSH start, start through another Node, restart after a crash, self-update, AppImage fallback. Nothing in a terminal may inherit the flag, by arguments or environment, and a Bun server must not get it.

## Trial

First runs with `off` and `same` only, to test the harness. Their numbers don't count. They led to two changes before any counted run: `idle1` was 75 s, when the C library had returned freed memory in some copies and not yet in others (300 or 420 MB in identical ones), and `output` was 30 MB, which took only 1.4 s.

The finished trial (3 rounds on Linux, 2 over Windows SSH) led to one more: all row sets now have 12 rounds instead of 10 on macOS and Windows, because six rounds go through all six orders of the three once. With only two arms `off` had always gone first, and the second copy was 2% slower on Linux.

The self-update check first failed because its folder lacked the command that marks a server tarball, so the supervisor offered no updates; the PR was not changed for it.

## Run 52651679342 is void

Its job `linux 4` ended in the uncounted warm-up with the PR build, waiting 180 s for an end mark. Very likely the mark came in a screen image, which the client didn't search: a client that pauses 300 ms at 6 of 10 MB caused this every time, on main and on the PR (run 52687475533). Not proven for this job, and not shown to be independent of the flag.

The other 11 jobs are void too: their files don't say whether text was dropped, and a drop would shorten a flood time unseen. No result of any of them was read. The lead decided this and the repeat of the whole run. The client now finds the mark in images, counts bytes and frames, and records server log and process state when a wait runs out.

A dry run of main alone (52691129285, not counted) saw every forced drop and wrote the record of a wait that ran out. `off` dropped half the time at pauses of about 175 ms (Linux), 200 ms (Windows) and 240 ms (Windows over SSH); 10 points there are about 5 to 7 ms of pause. The two copies of main differed by up to 25 points in single rounds, so 48 rounds give about ±5 to 6. The limit of 10 points comes from that.

The section on dropped text, the order and the rule for broken jobs were added before the repeat. Nothing else changed.

macOS, before any macOS result: run 52699239764 stopped before the first start, because main now needs `bin/orca-process-query` and its checksum, which v1.4.327 doesn't ship. The Mac jobs build that helper from main's own source and put it beside the released files, the same one for all builds. The JavaScript is the very build of run 52698010255.

## Run 52698010255: LOSS on dropped text in all three row sets; one probe for the cause (not counted, no verdict)

One Linux job, 6 rounds, the same three builds, each with the same notes added to the server: per output block the time, bytes in flight and bytes waiting, and every garbage collection. The client notes when its pause begins and ends. Every second pair of blocks pauses 400 ms, so that all builds drop and the time until then can be compared.

Written before the probe: the server drops when more than 2 MiB in flight plus 256 KiB waiting are not confirmed. If speed alone is the cause, the drop comes at the same number of bytes in all builds, the PR reaches it sooner, and bytes at the start of the pause don't differ. If not, one of these differs: bytes at the start, block size, or a long gap in the output.
