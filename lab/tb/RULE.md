# Takeback: the rule, fixed before the first counted run

Setups: Linux x64, Linux arm64, macOS arm64, Windows x64 with Defender on and with it off. Each on its own GitHub runner.
One run: a daemon with five shells. `a` prints numbered lines; `b` is resized and `e` is closed by a second client, and `d` ends by itself, all from the moment the new daemon stops at its step. The app is only its daemon launcher, without a window. Daemons run on Node.

Counted: 20 runs of the fix for each of

- `before` the claim, `claimed`, `adopted`, `resumed`: the new daemon is killed there
- `throws`: it stays alive and its import fails after the claim
- `app`: daemon and app die together, and the app starts again at once
- `hold-die`: it stands still for 3 s after the claim, then dies
- `hold-go`: it stands still for 3 s after the claim, then goes on

Each run passes when

1. `a`, `b`, `c` live: at the end of the first start, 75 s after the stop, and after the next start of the app
2. at the first look after the start, `b` and `c` run one input exactly once and a new terminal opens
3. lines start at 1, none repeated, none missing. Exception: after `resumed`, lines the new daemon had already taken may be missing; the number is reported
4. `d` is gone and not listed
5. except in `hold-go`: `b` has the new size, `e` is gone and not listed
6. the old daemon serves and the owner record is unchanged; in `hold-go` the new one serves and the old one is gone; in `app` either may serve
7. the next start takes over from the old daemon (not asked in `hold-go` and `app`)

Controls on main, 3 each: `claimed`, `throws` (old terminals must not answer, or the run shows nothing), `hold-go`.

Whole takeovers: 50 on main and 50 on the fix, in turn, alone on the machine. All five shells live, no line missing or repeated. Time from the fence to "output resumed" and to "moved in": the upper end of the 95 % range of the difference (fix minus main) is at most 10 % of main's median, or 5 ms if that is more.

A broken run is a failure, not left out. No limit is loosened afterwards. If a setup fails, all of it is run again after the cause is fixed.

# Added before the first counted run of updates that change the protocol

Here the new daemon (protocol 78) already serves the app when it takes over from the old one (77). Same setups, stops, numbers, controls and limits, in runs of their own. Differences:

- 6: the recorded owner and the serving daemon are judged for the old terminals; new ones open on the new daemon, which the app starts again if it died.
- 7 is not asked: while the new daemon has terminals of its own, main does not move old ones either.
- Whole takeovers: "moved in" does not exist; the time to "old one leaves" takes its place.

Reported as rows of their own for both kinds of update, over all stops but `hold-go`: resized, closed, and ended by itself in the window. Each must be all of them.

## Script fault in 53292806243, found 2 January, before any run was repeated

Linux x64 and arm64 passed whole. On Windows, 0 of 200 whole takeovers, run one at a time, lost a shell, but about 1 in 7 of the stops did, run six at once, at every step, also where the new daemon had died before it touched anything; some "dead" shells were "alive" later. Windows gives process numbers out again at once, and the script ended and judged processes by number alone, so one lane ended another's shells. A process now counts only if it was born before its number was known. Mac numbers also wrap within minutes there.
Lines seen twice (Windows only, 1 in the answer, gone in the next answer): not explained yet, so the answer's text around them is now kept. The limit stays: nothing twice.
Mac broke after 70 good takeovers, main and fix alike: the first daemon of a run did not start. The reason is now kept.
win-off, win-on and mac-arm64 are run again whole, and so are the protocol-changing setups on them. Nothing else changes.

Second finding in 53292806243, a fault of the fix and not of the script: with Defender on, 4 of 138 terminals closed in the window were still listed afterwards, as "exiting" (throws 0, 1, 10, hold-die 19). The old daemon had sent the close after the host had dropped it and before it saw the connection end, so it was lost; on Windows the daemon sends that only once. Made to happen on purpose on Linux, fixed, and kept as a race test. So every setup is run again whole with the changed fix, the two Linux ones too. Mac now ends everything a run started and keeps the number of processes and the load before each run.

Result of 53300574658 (fix at 22e816785a03): all six Linux and Mac setups passed. On Windows no shell was missing, no closed one was left and no run broke, in 640 stops; 17 runs failed on "a line twice" alone, and every second copy (the later starts' too) stood in the window's title: cmd.exe writes the command it runs there ("cmd.exe - echo N 56 ."), and the script counted the whole answer. Main had it once too, in a whole takeover. The script now counts the text without the title; twice in the text or in the host's own bytes still fails. The Windows jobs also never ended, because the script's helper kept it open; their rows were complete.
Every setup runs once more, whole, on the last commit (d03852ad5021). That run decides.

## Result of 53312075222 (fix at d03852ad5021), and what follows; written before any further counted run

linux-x64, linux-arm64, mac-arm64, cross-linux-x64 and cross-linux-arm64 passed and stand as long as the product code stays the same.

Windows: NOT PASSED, script fault. The record of the host's bytes was empty for the counting terminal in every stop of all four setups, on main and the fix. The script looked at the host's terminal 1; on Windows the daemon opens a short check terminal first, so the counting one is 2 (trial 53319783575). The script now takes the terminal that carries the lines, and there must be exactly one. The check also gets stricter: a line missing from the host's record fails too, except after `resumed`. Every record is kept, and on each one the check must report the same record with a line doubled and with a line taken out. All four Windows setups run again whole, after a trial that is not counted.

cross-mac-arm64: NOT PASSED, and it stays recorded so. The time until the old one leaves differed by 0.0 ms, between -6.8 and 6.1, limit 5.0: no slowdown seen, but the range is too wide for the limit. One more cross-mac-arm64 setup runs, with 150 normal takeovers a side instead of 50, because 50 a side on this runner leaves a range of about 6 ms either way. This replaces "the same size" in the first wording of this rule (f4d74272a17d); no run had started. Its stops (20 a step) are judged as before.
Both pause times are judged on all takeovers of 53312075222 and the new run pooled (pooled.mjs): 200 a side, none left out. The limit is unchanged: 10 % of main's pooled median, or 5 ms if that is more. The new run's own range is reported beside it and does not decide.
53300574658 is not pooled, because the product code in the measured time is not the same: the old daemon runs RustPtyHandle.suspend in every normal takeover, after the claim, and d03852ad5021 changed it. It had passed, so leaving it out does not help the result.
Differences are taken only within a runner, never across. The runner cannot be the unit: two runners leave one degree of freedom. So the range covers the spread within these two runners, not between runners; each runner's own medians are reported beside it. The outcome is final, also if it is still too imprecise. It is the last run for this question.

The trial 53320641145 (not counted): 60 of 60 Windows records hold the numbered lines, on main and the fix, ordinary and protocol-changing; with a line doubled or taken out, each was reported. The next run is the counted one: the four Windows setups and the last cross-mac-arm64.

Found in the trial 53320641145, written while the counted run 53322105526 was going: `firstLookAfter` is not the first look. It is taken after the whole app session and the script's own process check. In the first six Windows stops it showed 44 to 45 s, on main and the fix alike, and all six ended within 63 ms of each other, when the script's PowerShell helper first answered. By the host's bytes the old terminals answered typed input after 0.5 to 0.7 s. No limit uses this number. answered.cjs reads the real time from the bytes; that time is reported from now on.
