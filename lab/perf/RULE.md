# Rule for the new Mac server measurement

Written on 28 December 2026 before any round with a Bun server on this harness, sized only from identical Node servers (run 52217008179: 60 rounds for each chip, all complete, no failed operation). Known beforehand: the older Mac measurement, in which Bun was mostly faster and smaller, 50 MB of output was about equal, and resident memory with chats was not lower in every case.

Bar: **zero regressions**. Apple chips (macOS 15) and Intel (macOS 15) are judged apart. No margin may be widened and no row moved after the first counted round starts.

## Servers

Four side by side, one active at a time, every one started afresh in every round:

- `old`: Node server of v1.4.324 (`d785a30f152`), built from the tag, because the release has no Mac server archive
- `mainA`, `mainB`: the same Node server twice, from `89c70355bc0` (main `cf5939bd1f1` plus #85649)
- `bun`: the Bun server from the same build

Each server uses its own build's terminal daemon, on Node. Jobs check commits and checksums first. All four run on the same Mac in the same round. The order comes from all 24 orders in random sequence, kept apart for each operation.

If #85649 is rebased before the start, the new commits are written here first and the function checks are repeated on them.

## Rounds

| Kind | What it does | Apple | Intel |
| --- | --- | --- | --- |
| `type` | starts on a new profile and again (three of each on Apple, one on Intel), warm-up, 6 x 25 keys beside a flood, 60 quiet keys, 8 Ctrl+C presses x 6 (Apple) or x 2 (Intel) | 504 (8 jobs of 63) | 1,302 (14 jobs of 93) |
| `work` | memory idle, warm-up, 6 x (10 MB output, 3 colour, 3 agent output), 2 agent dialogs, memory after | 300 (4 jobs of 75) | 304 (8 jobs of 38) |

The number of rounds is fixed. None are added, whatever the result.

## Statistic

In a round: the mean over passes of each pass's median, or the 95th percentile of all its samples. Then the difference in percent (log ratio) between servers of the same round, and the mean over rounds without the highest and lowest fifth. 95% intervals: 2,000 bootstrap draws of whole rounds within each job. Bun is compared with the mean of `mainA` and `mainB`, and with `old`. `gate.py` does all of this.

## Judged

1. **Control.** On every decidable row the whole 95% interval of `mainB - mainA` lies within +-2.5%.
2. **Within the limit.** On every decidable row the upper end of Bun's 95% interval is at most +5%, against main and against `old`. For memory rows it is at most 0: not larger than Node.
3. **No regression.** Bun is not proven slower or larger on any row, decidable or not, against either. "Proven" means above zero at a level that gives 5% false alarms for all of a chip's comparisons together (48, so 3.08 standard errors). Any size counts, also below 5%.
4. **Behaviour.** Every dialog is recognised with the same reasons as Node. Bun has no more failed operations than the worst Node server. A Ctrl+C without a prompt within 60 seconds is a failed operation.

Rows: typing beside a flood (p50, p95), quiet typing (p50, p95), Ctrl+C (p50, p95), 10 MB, colour and agent output, server CPU for flood, output and agent output, first start, start again, and footprint and resident size of the server and of the server with its daemon and children (idle and after), and peak footprint.

**Not decidable with a reasonable number of jobs**, so printed but never called "within 5%":

- Intel: Ctrl+C p95 (about 5,100 rounds needed), quiet typing p95 (about 1,800)
- both chips: how long a dialog takes to show (about 1,700 on Apple, 3,400 on Intel). The answer after the server's 2-second look is only printed.

They can still fail under point 3.

## Outcome for each chip

- **Regression**: point 3 or 4 fails.
- **Not proven**: no regression, but point 1 or 2 fails or rounds are missing.
- **Passes on the decidable rows**: everything holds. The report names the undecidable rows next to it; it may not say "zero regressions" about them.

A difference whose 95% interval is above zero but does not meet point 3 is listed as suspected. With 48 comparisons about one such row is expected by luck. If main's Node server is slower than `old`, that is reported as a finding about main; a Bun result slower than `old` still counts.

## Failed jobs and rounds

- A job is run again, once, only if its Mac was lost and left no result file. Jobs stopped by time or error keep the rounds they have. All of them are named.
- A round counts for a row only if all four servers have that row. Fewer than 90% of the planned rounds on any row: that chip is not proven.
- Failed operations are never removed or repeated; they count under point 4.
- A fault in the harness discards the whole run for that chip, whatever its numbers say, and needs a new rule.
- Jobs print no measurements. Results are opened once, when every job of both chips has ended.

## Before the first counted round

The harness gets the fourth server and the two kinds of round. One trial job of each kind and chip (6 rounds) follows. Only its round times, failed operations and orders are read, and its rounds never count. If a job would take more than 5 hours 30 minutes, the same rounds are split over more jobs.

## What this does not cover

Memory with chats loaded, macOS 26 and 27, signed builds, real user profiles. The older result that resident memory with chats was above one of the Node servers in two cases stands, and is not answered here.

## Chance of a wrong answer

If the noise is as in the identical rounds, identical servers pass the control on all decidable rows together about 94% of the time on Apple and 97% on Intel. The noise comes from two Macs of each kind; one was three to seven times noisier than the other for some rows, and four servers may be noisier than three. If it is higher, the result is "not proven", never a pass. `gate.py` was tried on identical rounds drawn again up to the planned size: control held, no regression found. With 3% added to typing and output it reported exactly those rows.
