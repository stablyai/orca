# Next run for #94170: smaller young generation plus a larger waiting limit

Written on 2026-12-30, before anything here was measured; changed on 2026-12-31, still before. #89021 and #91471 will not be merged, and the lead released this run as the one try: if any row is worse than main, #94170 stops and no third variant follows. **The section "Changes of 2026-12-31" at the end wins where it differs.**

It continues `../RULE.md` (run 52698010255: LOSS on dropped text). Everything there stays unless this file says otherwise. No limit is loosened.

## The change

`larger-waiting-limit.patch`: output waiting behind a full window may be 1 MiB instead of 256 KiB. It has its own constant, because the old one also limits the phone's stream, output during the first image and output with credits; those stay at 256 KiB. The patch applies to main at b71bdcd7f99 and to both PRs as of today. It is not in the PR and is untested.

Why 1 MiB: a drop comes at 2 MiB in flight + the limit. That is 2.25 MiB today and would be 3 MiB, a third more. On Windows the PR reached the old limit as if output came about 20% sooner (17 to 23).

To check when it is applied: each confirmed block sums up the whole queue again. A queue of many tiny blocks could be four times as long and make that slow. If so, subtract instead of summing.

## Builds and rounds

`off` = main after both merges, `same` = its second copy, `on` = the PR with the patch. Row sets, order and rounds as before: 48 on Linux, 48 each on Windows and Windows over SSH; macOS 3 x 12 only after those pass. `delay95` had no answer on Windows, so each round has 600 key presses instead of 200. If the control is still too noisy there, that is NO ANSWER, repeated once as before.

## Rows

"Control" is `same` against `off`. A row whose control interval does not lie within plus or minus the row's own limit is NO ANSWER. COST: lower end above 0 and upper end above the limit. COST, LOSS and NO ANSWER all block the merge.

| Row                                 | Passed if                                                                                          | Reason, from what a user notices                                                                                       |
| ----------------------------------- | -------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| Memory: start, idle, peak           | upper end at most +3%                                                                              | memory is what the PR is for. 3% of the peak is about 14 MB, too little to notice                                      |
| Output time and CPU, 100 MB         | upper end at most +3%                                                                              | about 0.2 to 0.3 s in 7 to 10 s of heavy output; more would be a price for memory nobody asked for                     |
| Key delay, median and p95           | upper end at most +3%                                                                              | 1 to 2 ms, far below what a typist feels                                                                               |
| Drops at the edge                   | as before: LOSS if the lower end is above 0; passed if not and the upper end is at most +10 points | a drop cuts the pane's history to 1,000 lines, and the user cannot get it back by scrolling. Main alone sets the pause |
| Drops without a pause               | as before: LOSS below a 2.5% chance                                                                | the same loss, without any stall                                                                                       |
| A. Lines after a drop               | none missing, none doubled with `on`                                                               | wrong text is worse than any delay; one case is a fault                                                                |
| B. Catching up after a stall        | upper end at most +3%                                                                              | about 20 to 35 ms of a 0.7 to 1.1 s flood; the user waits for the prompt                                               |
| C. Age of the shown text, slow link | upper end of `on` minus `off` at most 100 ms or 10% of main's median, whichever is larger          | under 100 ms feels immediate; where main already takes seconds, a tenth more hardly changes the wait                   |
| D. Ctrl+C on a slow link            | as C, for median and p95                                                                           | the user presses it because it is too much already; every extra second reads as "it didn't work"                       |
| E. Many stalled viewers             | upper end of `on` minus `off` in peak memory at most 0                                             | the PR may not use more memory than main in the case its larger limit is made for                                      |

The 100 ms and 10% are my judgement, not from a source or a measurement.

### A. Lines after a drop

In the packaged app on Linux, Windows and macOS: number every line, force a drop, wait until the pane settles, then read the whole pane. Every number between the first and last shown must appear once and in order. At least 300 floods with a drop per build and platform; none in 300 means fewer than 1% with 95% certainty. If main has faults too, report them apart; `on` still needs none. A pane reduced to 1,000 lines is not a fault here, because main does the same; count it.

### B. Catching up

Client pauses of 400 ms, where every build should drop, and main's edge pause. Time from the end of the pause until the end mark is on the screen. The two are judged apart.

### C and D. Slow link

A proxy between client and server: 1 and 10 Mbit/s, 100 ms round trip, a small bounded buffer, compression as shipped. Linux runners, `orca serve`, all three builds, one at a time, 48 rounds.

- Two loads: a flood at full speed, and a steady stream at 1.5 times the link's rate. The steady one is likely the worst case, because the queue stays full without being replaced by an image.
- C: every line carries the time it was printed. Age of the newest line on the screen, sampled every 100 ms for 30 s; median and p95 per round.
- D: after 15 s, Ctrl+C. Time until the prompt is on the screen, by text or image. Five per round and load.
- Record whether an image or text brought it, and the bytes in flight and waiting at that moment.

**Expected before measuring: this may fail.** Without compression, 0.75 MiB more takes up to 6.3 s at 1 Mbit/s and 0.63 s at 10 Mbit/s. Main can already have 2 MiB in flight, which is 16.8 s and 1.7 s. If it fails, the fix is not a wider limit here but a larger waiting limit only for viewers whose recent confirmations were fast. That would be a new build and a new run.

### E. Many stalled viewers

50 terminals, 3 viewers, all stopped for 10 s while every terminal prints 10 MB; peak memory of the server, 24 rounds on Linux.

Per viewer each terminal waits on its own, so by calculation the larger limit adds at most:

| Stalled terminals x viewers | Waiting text today | With 1 MiB | More      |
| --------------------------- | ------------------ | ---------- | --------- |
| 1 x 1                       | 0.25 MiB           | 1 MiB      | 0.75 MiB  |
| 50 x 1                      | 12.5 MiB           | 50 MiB     | 37.5 MiB  |
| 50 x 2                      | 25 MiB             | 100 MiB    | 75 MiB    |
| 50 x 3                      | 37.5 MiB           | 150 MiB    | 112.5 MiB |
| 50 x 5                      | 62.5 MiB           | 250 MiB    | 187.5 MiB |

The PR saved 119 MB of peak memory on Linux and 142 to 145 MB on Windows. So about 3 viewers with 50 stalled terminals each use up the saving on Linux, and 4 on Windows. In flight nothing changes: at most 8 MiB per connection. That cap also means that with 50 terminals each gets little of it and starts waiting sooner. The remedy, if needed: one shared allowance for the extra text per server, for example 16 MiB, after which 256 KiB applies again.

## Recorded, without a limit

On every platform, for each pause: when it began and ended, bytes in flight and waiting at its start, bytes made until the drop, time until the drop, and garbage collections. They explain a result and never change a verdict. The notes in the server are the same in all builds.

## Apart from this: history after a drop

The 1,000 lines a viewer gets back after a drop are an existing fault on main and get their own PR, also after the two merges. That change must not be in either build here.

## Changes of 2026-12-31, before any measurement

`off` = main 8baae63730b, `same` = its second copy, `on` = #94170 with that main merged, plus the larger limit. Released files and Node of v1.4.329. The queue of one viewer has at most a few hundred blocks, so summing them again costs nothing worth changing.

**Order.** The parts most likely to fail come first, C, D, E and the keys on a slow link. If one of them is worse than main, the rest isn't run.

### Slow links (C and D, replaced)

Asked for by the lead: 1 and 6 MB/s, 50 ms and 1 s round trip, on Linux and Windows. A proxy between client and server holds the rate, the delay and at most 256 KiB more. The client confirms what it gets at once, like an app that keeps up with its link. Text on the wire is encrypted, so nothing compresses. Loads: a flood at full speed, and a steady stream at 1.5 times the link's rate. 48 rounds per system (4 jobs of 12), all three builds in turn, 8 cells each.

- Age: every line carries the time it was printed. Age of the newest line, every 100 ms for 12 s from the fourth second on; median and 95th percentile per round.
- Keys: one every 300 ms in a second terminal on the same connection meanwhile, until its echo; median and 95th percentile.
- Ctrl+C: after those 12 s, until the program's answer to it is there, in text or an image.

For each of the five numbers in each cell, `on` minus `off` in ms, mean and 95% t interval over the rounds. Limit: 100 ms or 10% of main's mean, whichever is larger, as before. Passed if the upper end is within it; COST if the lower end is above 0 and the upper end above the limit; NO ANSWER otherwise, or if `same` is not inside the limit both ways.

Expected: at 1 MB/s, 0.75 MiB more takes 0.8 s, on top of about 2.4 s that main can already have on the way. That is a third more, so a flood at 1 MB/s will likely fail.

### Stalled viewers (E, replaced)

50 terminals, 3 viewers each on a link of its own, on Linux and Windows. All links stand still for 10 s while every terminal prints 10 MB. 24 rounds per system (3 jobs of 8), one build at a time. Peak of the server since its start, and the settled value 240 s after the flood. Passed if the upper end of `on` minus `off` is at most 0 for both: the saving must survive. COST if the lower end is above 0; NO ANSWER otherwise, or if `same` is not inside plus or minus 3%.

### If those pass

The rows of `../RULE.md` with 600 key presses, B, and:

- Pause until a drop, in ms: besides the shared pause, each build moves a pause of its own by 10 ms after each of 40 floods per round, so it finds where it drops half the time. Mean over the rounds from the second on, `on` minus `off` with interval. Passed if the upper end isn't below 0. This is reported in any case.
- A is done with the client instead of the packaged app: numbered lines, a 400 ms pause, 10 floods per build and round. No line may be missing or doubled between an image and the text after it more often with `on` than with `off`. What the app itself does with an image is the same code in all builds and isn't tested.

A session or job that breaks for a reason outside Orca is repeated once. A trial with `off` and `same` comes first and doesn't count.

Trial 53037177658 (main against itself, not counted): everything was measured. Settled memory on Linux after 120 s was 740 MB once and 413 to 420 otherwise, because the C library had not yet given memory back, as seen before; hence 240 s, the wait the old rule already has. Nothing else changed.
