# Growth trigger and pause check for the idle hand-back: pass rule

`main` = ab07c10b25b, `fix` = 230c8b82f69, `same` = a copy of `main`. Managed Node server only. The Bun server keeps 2 to 3 MB, so it gains nothing and never runs this (`lab/split/MEMORY.md`). The terminal daemon keeps its behaviour.

The change:

- **Growth trigger:** resident memory 48 MB above its lowest level since the last hand-back also makes one due, not only 30 s of processor time.
- **Pause check on both triggers:** no key and no request a person caused for 30 s, and no request in progress. A hand-back that only growth asks for also needs 10 s without any message, the app's own polls included. Without a pause it doesn't run; no deadline forces it.
- A request counts as the app's own if the client marks it as background or it is on the server's list of heartbeats and status reads, the same test the server's idle exit uses. Receipts for terminal output are no messages in this sense.

## Why this rule replaces the first draft

**Changed on 2026-12-29, after the noise run's forced hand-backs were read and before any judged run.** The first draft blocked on forced overlaps: the slowest key or request during a hand-back against a random moment. x64 (65 hand-backs) and arm64 (54) showed that no hand-back can pass that, main's included. Main has the same cost today, so the question is whether a user meets it more often with the change. The pause check was added for that reason, and the row was replaced by the rate below.

Counting real overlaps can't answer it: main has about one in 500 session hours, so even a change with none would need about 3,500 hours per build. Hence a calculated rate.

The two pause lengths (30 s, 10 s) were chosen on one recorded session (run 52544029424). That session is not used again. The rest of the first noise run was cancelled, because its sessions had no polls and typed without a pause; none of its session numbers were read.

After the first judged job starts, nothing here changes.

## Sessions

| Cell   | Clients | What they do, each client                                                     | Weight         |
| ------ | ------- | ----------------------------------------------------------------------------- | -------------- |
| quiet  | 1, 2, 5 | a terminal, a typed line, one chat left open, one more message at minute 24   | 30, 10, 5      |
| chat   | 1, 2, 5 | the same, and six long answers at minute 4 and at minute 24                   | 20, 6, 3       |
| steady | 1, 2, 5 | as quiet, and a log of 100 lines a second that never stops                    | 10, 4, 2       |
| many   | 1       | eight workspaces made at minute 4 and visited at minute 24                    | 10             |
| bursts | 1       | **stress case:** 5 to 20 keys, then 30 to 60 s of nothing, for the whole hour | 0, shown alone |

**Keys and clicks are scripted. That is not how a person types,** and the PR text says so. `bursts` is there because it is the worst case for a 30 s pause.

**Recordings:** real desktops on one SSH host for 60 minutes, x64, with a build of main that logs when each message arrives and how long its answer takes, never its content. 3 per cell, 33 in all. A recording in which a step fails is void and repeated once. On 2026-12-29 I cancelled 12 recordings, 7 of them about 20 minutes in, to give #89382 the slots; none was read, and they are recorded anew.

**Judged sessions:** `main`, `same` and `fix` side by side on one runner, x64 and arm64, 60 minutes, real timers. Each replays the messages of a recording of its cell at the recorded times: app polls as marked background requests, a person's requests as ordinary ones, keys as keys. The server does the cell's chats, output and workspaces at minutes 4 and 24. Job `n` replays recording `(n - 1) mod 3 + 1`.

## Blocking

1. **Overlap rate.** Hand-backs per session hour × chance that one overlaps a key or request.
   - Hand-backs per hour: counted in the judged sessions, per cell and build, x64 and arm64 together.
   - Chance: for each hand-back of a judged session, its minute (moved by up to a minute either way) is looked up in the recordings of its cell. `main` hands back there; `fix` at the first pause from there on, by its rule. It overlaps if a message arrives or a request is in progress during the hand-back. Its length is drawn from that build's own measured lengths in that cell on the CI runners.
   - **Main's rate is taken twice, and `fix` must pass against both** (tightened on 2026-12-29 before any recording was read or judged run started). Main always hands back about 2 minutes after its start, which in the recordings is right beside the scripted connecting and opening of terminals. A try of the judge on the discarded session showed that this alone made main's rate about 40 times higher than in quiet minutes, so nearly any change would have passed. The second rate therefore places each of main's hand-backs at any moment of the quiet minutes (10 to 23 and 31 to 60).
   - Interval: judged sessions and recordings are both drawn again as whole sessions within their cell, 4,000 times, and the calculation repeated. With 3 recordings per cell this understates the spread, so deviations are widened by √(3/2) for the recordings.
   - **Passes only if the upper end of `fix`'s 95% interval of the weighted rate is not above `main`'s rate.** No cell on its own, `bursts` included, may be clearly worse: the 95% interval of `fix` minus `main` wholly above zero fails.
2. **Pause rule.** Every real hand-back of `fix` is checked against the messages the server got: 30 s since the last key or person's request and none in progress; 10 s since any message if less than 30 s of processor time had passed since the last hand-back (readings of 28 to 32 s count as either). 50 ms of tolerance for the clocks. **One violation fails.**
3. **Delays of the whole session.** Keys and requests as replayed: p50, p99 and max per session, `fix` minus `main`, upper end of the two-sided 95% interval below the limit, per processor type over all cells.
4. **Memory never worse.** Private memory of the server at minute 60, `fix` minus `main`, in every cell, 5 clients included: upper end below 2% or 2 MB, the larger. The same for the daemon.
5. **Processor time** of the server over the session, per processor type: upper end below its limit.
6. **Gain.** Private memory at minute 22 or minute 42, weighted over the cells, lower with the whole interval below zero, on x64 and on arm64. No gain, no change.
7. **Loop guard.** From minute 42 on `fix` hands back at most once more than `main` in every session.

`same` against `main` must pass rows 3 to 5 by the same calculation; otherwise the row has no answer and is not passed.

## Limits and size

One noise run comes first: `main` against two copies of itself, every cell once per processor type. The limit for rows 3 and 5 is the two-sided 95% range of one session's `same` minus `main` (Student's t, all cells of a processor type pooled). The judged run has so many sessions per cell and processor type that rows 3 to 5 get an interval of at most half their limit, between 3 and 6. If 6 are not enough for a row, that is reported before the judged run. Limits and size go into this file, in ms and MB, before the first judged job.

## Reported, not deciding

- **Forced hand-backs** (main, keys and requests without a pause): x64 median 7.1 ms, longest 25.4 ms; arm64 median 6.6 ms, longest 17.9 ms. Something that does overlap waits about 0.2 to 0.8 ms longer at the median and up to about 19 ms in the worst case. This goes into the PR text.
- Real overlaps in the judged sessions, each hand-back's length and the memory it returned, and how often a due hand-back found no pause.

## Discipline

One judged run, no early looks, one judgement when all jobs have ended. A lost job is repeated once, and only if it left no data. **If the run doesn't settle it, or the interval is too wide to pass, the change is dropped** and a closing note written. #89382 keeps priority on CI slots.
