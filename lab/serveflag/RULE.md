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

A round starts all three side by side, each with its own files and profile, and measures them in turns, in rotating order.

## Numbers, server process only

- `idle0`: 45 s after the last start. `idle1`: 240 s after all work. `peak`: highest value since the start. Linux: Pss, peak resident (`VmHWM`). macOS: physical footprint and its peak. Windows: private bytes and their peak.
- `output`: time until a client has 100 MB of one terminal's output. `cpu`: the server's processor time for it.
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

Every job counts, except one that ends without a result file; it is repeated once.

## Starts and restarts

`starts.mjs` reads real command lines, pass or fail: `orca serve`, SSH start, start through another Node, restart after a crash, self-update, AppImage fallback. Nothing in a terminal may inherit the flag, by arguments or environment, and a Bun server must not get it.

## Trial

First runs with `off` and `same` only, to test the harness. Their numbers don't count. They led to two changes before any counted run: `idle1` was 75 s, when the C library had returned freed memory in some copies and not yet in others (300 or 420 MB in identical ones), and `output` was 30 MB, which took only 1.4 s.

The finished trial (3 rounds on Linux, 2 over Windows SSH) led to one more: all row sets now have 12 rounds instead of 10 on macOS and Windows, because six rounds go through all six orders of the three once. With only two arms `off` had always gone first, and the second copy was 2% slower on Linux.

The self-update check first failed because its folder lacked the command that marks a server tarball, so the supervisor offered no updates; the PR was not changed for it.

## Job `linux 4` of run 52651679342, written before any other job's result was read

It ended in the uncounted warm-up round with the PR build, waiting 180 s for an end mark. Very likely the mark came in a screen image, which `client.mjs` doesn't search: a client that pauses 300 ms at 6 of 10 MB causes this every time, on main and on the PR (run 52687475533). Not proven for this job, and not shown to be independent of the flag.

The rule has no answer for it. The exception is for a job "without a result file"; this one left a file, but without a finished round. The rule also doesn't say whether the client may be repaired. The same drop would shorten an `output` time unseen in the other jobs, since received bytes were not counted. Until this is decided no result is read and nothing is repeated.
