# Does the whole of Orca take less memory on Windows with the terminal daemon on Bun? Written before any run

This decides whether Windows switches at all. Windows x64, Defender on, hourly v1.4.331-hourly.202701021101 (e3a103fc5b43, holds the start-order list of #103103), the published installer, unsigned like every hourly.
Arms, same installed files, only the daemon's switch differs: `node`, `node2` = as shipped today; `bun`, `bun2` = `windows-daemon-v4` on. Every other helper runs as shipped for someone who opted in to the Bun helpers, the same in all four.
All four run at once on one runner, each with its own new profile and made-up history; the order they start in rotates over the runners. Jobs end within 60 minutes. Every reading checks which program really runs the terminals, that no failure marker exists and that the number of shells is right.

Sessions: 5 cmd terminals on 12 runners (THIS DECIDES) and 20 on 6 runners. Three moments:
1. `rest`: 6.5 minutes after the last terminal opened.
2. `output`: after 100 MB of coloured output (20 terminals: 200 MB) and another 6.5 minutes.
3. `helpers`: with the usage and history helpers running, one minute after they were asked.

What is counted: every process of that Orca (app, windows, GPU, helpers, daemon, terminal host, console hosts), not the shells.
- APP MEMORY = private resident pages of all of them + every shared file page once, however many of them hold it and under whatever name + shared memory without a file, each page divided by its number of holders. The page lists come from Windows itself, page by page.
- COMMIT = private bytes of all of them, added up.
Shown beside it: private alone, file pages alone, Windows' own files apart, the daemon alone, and what the machine's own counters give back (commit, available) when one Orca closes with its daemon.

Value of a runner = mean(`bun`, `bun2`) - mean(`node`, `node2`). Noise of a runner = mean of (`node2` - `node`) and (`bun2` - `bun`). Mean and 95 % t interval over the runners.

- SAVES = at 5 terminals, in all three moments, the whole interval of APP MEMORY is below -5 MB and the upper end of COMMIT is at or below +5 MB; and at 20 terminals, in all three moments, the whole interval of neither is above 0.
- COSTS = in any moment at 5 terminals the whole interval of APP MEMORY or of COMMIT is above +5 MB.
- NO CLEAR SAVING = anything else. Windows then does not switch for memory. Only SAVES is a reason to go on with the switch.
- The noise interval must lie inside -5..+5 MB for APP MEMORY and for COMMIT at 5 terminals, else that moment is unanswered, which is not a saving.

Needed: 10 whole runners of 12 and 5 of 6; a runner needs all four arms in all three moments. A runner GitHub loses is replaced once. A fault of the script is named and the run is done again whole. Missing and failed arms are reported. One run, judged once, no limit changes afterwards. Trials only check the script; their numbers are not used.

Seen before this was written (1.4.330 hourly without the new list, daemon and its helpers only): equal private memory, about 9 MB more shared and 11 MB more commit on Bun after heavy output with 20 terminals.

# Change after the trials and before any counted run

Windows takes pages away from idle programs within minutes, with 12 GB free and with two Orcas open just as with four (53299009288). Users get that too, so a resident number after it is right but depends on the minute it is read: two identical Bun Orcas were 34 MB apart. Chosen on the differences between identical arms alone:

| same program, two copies, 6 pairs of readings each way | typical difference (root mean square) |
| --- | --- |
| resident app memory | 16 MB |
| commit + file pages | 6 MB |

- THE DECIDING NUMBER is now COMMIT + FILE PAGES: private bytes of every process (resident or in the page file) + every resident shared file page once. It takes the place of APP MEMORY in the verdict; every limit above stays: below -5 MB with its whole interval, in all three moments, at 5 terminals, and never clearly higher at 20.
- COMMIT alone keeps its limit (upper end at or below +5 MB).
- Resident APP MEMORY is reported beside it and can only speak against: if its whole interval is above +5 MB in any moment at 5 terminals, it is not a saving.
- The noise limits (-5..+5 MB) apply to the deciding number and to COMMIT.
- Four Orcas at once stay, so Node and Bun are always compared on the same machine, twice, in rotated order.

Runners 1 to 8 with 5 terminals start first, the others when machines are free; nothing is judged or read between, except whether a job finished.
What was seen before this: the trial's rows were printed whole while the script was checked, Node against Bun too (at rest both about 520 MB resident and 495 MB commit). The choice above uses only the identical arms.
