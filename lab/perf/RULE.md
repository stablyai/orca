# Rule for the new Mac server measurement

Written on 28 December 2026 before any round with a Bun server on this harness, sized only from identical Node servers (run 52217008179: 60 rounds for each chip, all complete, no failed operation). Known beforehand: the older Mac measurement, in which Bun was mostly faster and smaller, 50 MB of output was about equal, and resident memory with chats was not lower in every case.

**Changed on 28 December 2026, before any counted round, on the coordinator's word:** the released server is now v1.4.325 instead of v1.4.324, because users have it. The measured build is #85649 rebased onto the main commit v1.4.325 was cut from, instead of `89c70355bc0`. Known at that time: the round times and the `mainB - mainA` noise of the Apple trial, and that some chats on main never got an answer there. No result of a Bun server or of `old` had been read. Limits, rows and round counts are unchanged.

Bar: **zero regressions**. Apple chips (macOS 15) and Intel (macOS 15) are judged apart. No margin may be widened and no row moved after the first counted round starts.

## Servers

Four side by side, one active at a time, every one started afresh in every round:

- `old`: Node server of v1.4.325 (`baae60bf2c9`), built from the tag, because the release has no Mac server archive
- `mainA`, `mainB`: the same Node server twice, from `1013f92da92` (main `a7b547a580f` plus #85649)
- `bun`: the Bun server from the same build

Each server uses its own build's terminal daemon, on Node. Jobs check commits and checksums first. All four run on the same Mac in the same round. The order comes from all 24 orders in random sequence, kept apart for each operation.

#85649 stays on this commit for the measurement. See "What a pass covers".

## Rounds

| Kind | What it does | Apple | Intel |
| --- | --- | --- | --- |
| `type` | starts on a new profile and again (three of each on Apple, one on Intel), warm-up, 6 x 25 keys beside a flood, 60 quiet keys, 8 Ctrl+C presses x 6 (Apple) or x 2 (Intel) | 504 (8 jobs of 63) | 1,302 (14 jobs of 93) |
| `work` | memory idle, warm-up, 6 x (10 MB output, 3 colour, 3 agent output), 2 agent dialogs, memory after | 300 (4 jobs of 75) | 304 (8 jobs of 38) |

| `chat1`, `chat5` | memory with 1 and with 5 chats, see below | from the trial | from the trial |

`chat` rounds are spread evenly through the `work` jobs. Their number is written here after the trial and before the first counted round.

The number of rounds is fixed. None are added, whatever the result.

## Memory with chats

Memory is the main reason for this switch, and the older result was mixed, so a pass has to answer it.

In a `chat` round all four servers run together. Each makes its chats, each chat gets an answer of about 200 KB from a stand-in agent, and the server is restarted. After that every chat is used once more. When the last answer is complete, all four are left alone for at least 5 minutes and then read within a few seconds. The stand-in agent runs on the same Node beside every server.

Read for the server, and for the server with its daemon and children: the physical footprint and the resident size.

**Limit:** Bun is not above Node, against main and against `old`: the upper end of the 95% interval is at most 0.

**If footprint and resident size disagree, the footprint decides.** This was written before the trial. It was known then that Bun's footprint had been far lower in the older measurement, and that the resident size had been mixed. The reasons do not depend on that:

- The footprint is what macOS charges to a process, and what Activity Monitor shows as its memory. It holds everything the process has written, also after macOS compressed it or moved it to disk. Only that memory has to be kept.
- The resident size leaves out compressed pages, so a server looks smaller when the Mac is short of memory. With four servers on one Mac that depends on luck, and did happen to a Node server in the older measurement.
- It also counts pages that macOS can drop at any time without writing them: the program file itself, and memory the server has already given back.

So on chat rounds:

- The footprint rows must pass the control and the limit. If not, the chip does not pass.
- The resident rows are judged by the same numbers but cannot fail the chip. If Bun is proven larger there, or the row is not shown to be at or below Node, the verdict and the PR text must say so in the same sentence as the pass. `footprint` output for each server is stored with every round, to show which pages make the difference.

This exception is for chat rounds only. In the rounds without chats Bun must not be above Node on either.

## Statistic

In a round: the mean over passes of each pass's median, or the 95th percentile of all its samples. Then the difference in percent (log ratio) between servers of the same round, and the mean over rounds without the highest and lowest fifth. 95% intervals: 2,000 bootstrap draws of whole rounds within each job. Bun is compared with the mean of `mainA` and `mainB`, and with `old`. `gate.py` does all of this.

## Judged

1. **Control.** On every decidable row the whole 95% interval of `mainB - mainA` lies within +-2.5%.
2. **Within the limit.** On every decidable row the upper end of Bun's 95% interval is at most +5%, against main and against `old`. For memory rows it is at most 0: not larger than Node.
3. **No regression.** Bun is not proven slower or larger on any row, decidable or not, against either; resident size with chats is reported as described above instead. "Proven" means above zero at a level that gives 5% false alarms for all of a chip's comparisons together (64, so 3.16 standard errors). Any size counts, also below 5%.
4. **Behaviour.** Every dialog is recognised with the same reasons as Node. Bun has no more failed operations than the worst Node server. A Ctrl+C without a prompt within 60 seconds is a failed operation.

Rows: typing beside a flood (p50, p95), quiet typing (p50, p95), Ctrl+C (p50, p95), 10 MB, colour and agent output, server CPU for flood, output and agent output, first start, start again, and footprint and resident size of the server and of the server with its daemon and children (idle and after), and peak footprint. With 1 and with 5 chats: footprint and resident size of the server, and of the server with its daemon and children.

**Not decidable with a reasonable number of jobs**, so these are printed and always reported as "not proven", never as "within 5%", also in the PR text:

- Intel: Ctrl+C p95 (about 5,100 rounds needed), quiet typing p95 (about 1,800)
- both chips: how long a dialog takes to show (about 1,700 on Apple, 3,400 on Intel). The answer after the server's 2-second look is only printed.

They can still fail under point 3.

## Outcome for each chip

- **Regression**: point 3 or 4 fails.
- **Not proven**: no regression, but point 1 or 2 fails or rounds are missing.
- **Passes on the decidable rows**: everything holds. The report names the undecidable rows next to it; it may not say "zero regressions" about them.

A difference whose 95% interval is above zero but does not meet point 3 is listed as suspected. With 64 comparisons one or two such rows are expected by luck. If main's Node server is slower than `old`, that is reported as a finding about main; a Bun result slower than `old` still counts.

## Failed jobs and rounds

- A job is run again, once, only if its Mac was lost and left no result file. Jobs stopped by time or error keep the rounds they have. All of them are named.
- A round counts for a row only if all four servers have that row. Fewer than 90% of the planned rounds on any row: that chip is not proven.
- Failed operations are never removed or repeated; they count under point 4.
- A fault in the harness discards the whole run for that chip, whatever its numbers say, and needs a new rule.
- Jobs print no measurements. Results are opened once, when every job of both chips has ended.

## Before the first counted round

The cause of the chats that never get an answer is known, and the function checks have passed again on the measured build. The new builds need a new trial.

One trial job for each chip runs 6 rounds of every kind. Only its round times, failed operations, orders, and the memory difference between the two identical servers are read (`trial.py`), nothing about Bun or `old`. Its rounds never count. The number of `chat` rounds is sized from that difference, for a control within +-2.5% with 97.5% chance. If a job would take more than 5 hours 30 minutes, the same rounds are split over more jobs.

Counted rounds also wait for the Ctrl+C question to be judged, and for the coordinator's word.

## Macs

At most 6 at a time for this study. No new job starts beyond 2 while the Mac daemon tests or checks on main wait for a Mac. The queue is read before each batch (`turn.sh`).

## What a pass covers

Only the measured build, `1013f92da92`.

**Condition for merging #85649:** main's #89469 (`f81c126874a`: replace a Bun server that hangs before it publishes its port, and the renamed switches) is not in the measured build. It comes in after the measurement, with a version of its hang check that works on a Mac (it reads `/proc`), and the hang checks are repeated on all four Mac types. A passed measurement alone does not allow the merge.

After #85649 is rebased, before it can rely on this result:

- the function checks run again on the new build;
- a short before/after check compares the measured build with the rebased one, Bun with Bun and Node with Node, to show that newer commits on main did not change the result. Its rule is written before it runs. It cannot turn a failed or unproven result into a pass.

## What this does not cover

macOS 26 and 27, signed builds, real user profiles, a real chat agent, more than 5 chats, or chats left alone for hours.

## Chance of a wrong answer

If the noise is as in the identical rounds, identical servers pass the control on all decidable rows together about 94% of the time on Apple and 97% on Intel. The noise comes from two Macs of each kind; one was three to seven times noisier than the other for some rows, and four servers may be noisier than three. If it is higher, the result is "not proven", never a pass. `gate.py` was tried on identical rounds drawn again up to the planned size: control held, no regression found. With 3% added to typing and output it reported exactly those rows.
