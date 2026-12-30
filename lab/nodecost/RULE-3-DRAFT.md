# DRAFT: the rule for the next head of #89382, only if 028ed5d5352 fails

Not in force. It takes effect when the coordinator has approved it and it is committed with both commits filled in, before anything of the new head is built or measured. `fix` = (new head), `base` = (the main it contains).

`RULE.md` and `RULE-NEXT.md` apply unless this page says otherwise. If 028ed5d5352 fails, it stays recorded as failed under them. No number of an earlier head counts for the new one. One full run, one second stage, no third.

## What changes and what doesn't

Changes: the speed rows of Node as shipped (parts 1 to 3), and the memory of the service (part 4). Unchanged, with rows, limits and verdicts as they are: Bun, the desktop with `MERGE-DESKTOP.md`, the terminal's memory rows on every runtime, server speed, the window. Rows of the switched-off fast path stay listed separately.

## Why

A collection's cost falls on whichever row is running, and allocating less moves it. Main with half as many terminals opened per pass, and no code of the PR, "loses" about as much in `restore wide` as 028ed5d5352. A row's time with collections in it therefore can't say whether that row got slower. Collections still cost users time, so parts 1 and 3 count all of them.

## The version to judge (added for the smaller PR)

- `fix` = parser + options only (now local commit `9bcd3ecaa45`). Line layout is out, and with it the memory saving on long history; Lifecycle is out unless the parts run shows a clear gain and no loss anywhere.
- It is rebuilt on the main it will merge into. The head is frozen only after CI and the review threads are clean, and nothing is counted before that. The parts run used an older main and never counts.
- The counted run uses the exact pushed head on Linux, Windows and macOS, Node and Bun, with `snapshot linkrow` and the Electron window included. This rule is committed before it. macOS is measured only there.
- Run 52699313059 (parts on two Macs, a diagnosis) was cancelled by its author at 07:07 UTC, 2026-12-30, after the coordinator's first Mac decision. It has no result, none was read, and it isn't repeated.
- **Gain** (accepted by the coordinator): on Node, the upper end of the two-sided 95% interval of `open` must be at most -5% on each of Linux, macOS and Windows. A platform without an answer isn't a pass. Without this gain the PR is dropped, even if nothing got slower.
- **Bun**: no row may be slower beyond the limits of `RULE.md`. `open` is published for Bun in the same way; if the gain is only on Node, the PR says so.
- **Real time**: next to every percentage of `open` and of the `parse` rows stand main's own time and the difference, per terminal opened and per MB parsed. The coordinator decides go or drop on these before anything is pushed or counted.
- **macOS**: every row against main, `snapshot linkrow` included, which failed in 028ed5d5352. That row can't end as NO ANSWER on macOS.
- **Window**: its own check in the Electron window, all desktop rows of `RULE.md`, reading rows included, at the limits of `RULE.md` and `MERGE-DESKTOP.md`. It needs an answer on every platform.

## Builds

- `base`, and `same`: a second copy of it.
- `fix`.
- `less`: `base` with 50 instead of 100 terminals opened per pass. It checks the method and never decides for the PR.

## Which of Node's memory settings decide

Parts 1, 3 and 4 run at `--max-semi-space-size=4` (terminal service), at `8` (remote server) and without the flag ("default"). Every setting that decides must pass by itself. The others are published with the same three words and don't decide.

A process is judged at the setting it ships with. If any shipped start of it on a platform lacks the flag, default decides there instead.

Real command lines of the released v1.4.327 (`lab/flags/check.mjs` on `nwparker/scratch-v8-flags`, runs 52637574913, 52640059664, 52641794605, 52643189027):

| Process          | Start                                                        | macOS    | Windows | Linux |
| ---------------- | ------------------------------------------------------------ | -------- | ------- | ----- |
| terminal service | by the desktop (macOS: launchd; Linux: package and AppImage) | 4        | 4 (1)   | 4     |
| terminal service | directly, by a server                                        | 4        | 4       | 4     |
| terminal service | AppImage without a usable extracted copy (2)                 | -        | -       | none  |
| remote server    | over SSH; WSL (`setsid`)                                     | 8        | none    | 8     |
| remote server    | `orca serve`, with the services that run it                  | none (3) | none    | none  |

1. Seen when the installed app ran as a server's helper, not from its window.
2. Read in the code (`daemon-appimage-launch.ts`), not run.
3. The Mac app serves from Electron's main process unless `ORCA_SERVE_RUNTIME=orcad` is set. Neither has the flag.

So as things ship today, **default decides for the remote server on every platform and for the terminal service on Linux**; 4 decides for the terminal service on macOS and Windows. The AppImage fallback counts as a shipped start (lead's decision). #94170 adds the missing flags. Only once it is merged into main before `base` is chosen, and the same check on a build of `base` shows the flag in every start above, 8 decides for the remote server and 4 for the terminal service on Linux.

## Part 1: the whole pass, all collections included

Sum of all rows of a pass; processor time of the whole process, so collector threads count (Windows: elapsed). One number per job as in `RULE.md`, 8 jobs per platform on Linux x64, Linux arm64, macOS and Windows. The upper end of the two-sided 95% interval must be at most +2% on every platform, at every deciding setting.

## Part 2: each row, collections excluded

- Before the rows with plain text, logs and wide characters a full collection is forced, before every row a young one. The young generation is 96 MB, so the settings above make no difference here and this part runs once.
- Collections are recorded. A sample with one inside is dropped. If more than 10% of a row's samples are dropped in any build, the row has NO ANSWER.
- The upper end of the two-sided 95% interval must be at most +3% for every row on every platform. A row with its interval wholly above 0 but within the limit passes and is listed as a small loss.
- Method check: `less` must meet +3% in every row except `open`. If it doesn't on a platform, collections still leak into the rows there and the whole of part 2 has NO ANSWER on it.
- The same rows with collections inside are published next to these.

## Part 3: collections

Per pass: number of collections, and their total time, young and full together and also listed apart. For each of the two numbers, on each platform, at each deciding setting:

- fails if the 95% interval of `fix` minus `base` is wholly above 0;
- NO ANSWER if it isn't, but its upper end is above +3% of main's value;
- otherwise passed.

"Not above main" can't be asked without a margin: an identical copy would fail it about half the time.

## Part 4: memory

Linux x64 and arm64, 8 jobs of 20 rounds, for the terminal service and for the server process, each at its deciding setting: idle and full as before, plus **peak**, the highest resident memory (`VmHWM`) since start, new.

- All three: upper end of the interval at most +3%.
- Idle and full also fail, as in `RULE.md`, if the mean is at least +0.7% and the two-sided 95% interval is wholly above 0, even under +3%.

Live memory after a forced collection is published and doesn't decide. The window keeps its limits, peak included.

## Control and unanswered rows

`same` must lie within the limit on both sides by its one-sided 95% bound, otherwise that number has NO ANSWER. NO ANSWER is never a pass and no limit is widened to avoid one.

- **Whole pass, collections and memory** (parts 1, 3 and 4) need an answer on every platform they run on, at every deciding setting. If one has none after the second stage, the PR isn't merged.
- **Single rows** (part 2) may end without one, most likely on macOS. They are listed in the PR as unanswered, except `snapshot linkrow` on macOS (see above). If the whole of part 2 has none on a platform, the coordinator decides explicitly.

## Second stage

What didn't pass is measured once more on new runners, with at least as many starts, and that alone decides. Part 2 runs all rows again, not only the failed ones, so what runs before a row stays the same.

## How many starts

Set by a trial with `base`, `same` and `less` only, never the PR, then committed here before the PR is built. Aim: a half width of 2% or less in part 2.

From 8 to 12 starts per platform, `same` needs very roughly this many: Linux x64 up to 215 for the worst row, 12 to 60 for most; Windows up to 520; macOS up to 480. macOS probably can't reach that for every row in the time allowed. Such rows end as NO ANSWER.

## Known before writing this

The author had seen all of this, so the rule isn't blind:

- the whole first stage of 028ed5d5352. Default, whole pass on Node, upper ends: macOS -0.9%, Windows -1.9%, Linux x64 +0.3%, arm64 -2.8%;
- run 52612086486, collections excluded, 8 to 12 starts per platform: no loss shown in `parse marks` or `restore wide`, a small one in `snapshot linkrow`;
- the same run, default: 028ed5d5352 makes **more** collections per pass than main, +0.22 ±0.13 on Linux x64, +0.84 ±0.14 on macOS, +0.55 ±0.21 on Windows, of about 3. Young ones take 4, 19 and 4 ms longer. **It would fail part 3 wherever default decides;**
- one local Linux machine. At 4, 8 starts: 8.3 ±0.4 fewer young collections than main's 93.9, their time not measurable (+7 ±44 ms). At 8, 44 starts: 4.8 ±0.6 fewer than main's 46.0, taking 25 ±14 ms less of 241;
- idle memory of the service in the first stage: up to +1.4%, which the 0.7% test failed. In 28 later rounds: +0.20 ±0.42 MB.

## Text for the PR

> **The measuring rule changed after a failed run.** Head 028ed5d5352 failed the first rule: (rows and numbers of its second stage). That result stands. We then found that a garbage collection's cost falls on whichever terminal test is running, and that allocating less moves it between tests. Unchanged code that makes less garbage shows a similar loss. The new rule was written after seeing those results and committed before the new head was measured. On Node it judges the whole run with all collections, each test without them, and the number and time of collections. It uses the memory settings our programs ship with (settings and platforms); the first rule used Node's default, where 028ed5d5352 caused more collections than main. Results of both rules are below.

## Answered questions

1. The AppImage fallback counts as a shipped start.
2. The missing flags go into their own PR, #94170, judged on its own merit. Until it is merged and checked, default decides where a flag is missing.
