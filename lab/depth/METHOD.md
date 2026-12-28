# First terminal text after a restart. Written before the runs it judges.
Builds, all from main df685fdae38 with the same added log lines: `before`; `same` (a byte copy of `before`, the control); `next` (the fix). `old` (first version of the fix) only in the click test.
RUN      Packaged Linux app, 12 / 30 / 60 terminals of 5,000 kept lines, 8 clean runners for each number. On one runner: 6 rounds of the three builds, order rotated each round.
FIRST    Time from the process start until the terminal on screen shows its last line. The test does not touch the app until then.
RULE     On each runner: median of `next` minus median of `before`. PASS for a number of terminals when the 95 % t-interval of these 8 differences ends at or below +50 ms (about 1 %),
         and `same` minus `before` has an interval that includes 0. Otherwise it is SLOWER or UNPROVEN. No runner is left out unless the test script itself broke. No reruns to get a pass.
DEPTH    0 terminals short (< 4,900 of 5,000 lines) in every reopen of `next`.
AFTER    From the first text on, 20 keys at 100 ms: time from key to its letter on screen (in the page), and the longest gap between two frames in the 5 s after the first text.
         `next` must not be over `before` by more than 5 ms at the median or 50 ms in the longest frame gap (medians over runners, same interval test with these limits).
CLICK    12 terminals, every rebuild made 1,500 ms slower. Right after the first text: click a hidden terminal that is still waiting. Time until its last line shows. Reported for all builds.

CHANGED after one trial runner (12 terminals, script check, its numbers are not counted): dialogs are closed before the keys are typed, because three first reopens stopped there; the click test uses
1,500 ms instead of 800 ms, so that waiting behind others and rebuilding itself can be told apart. Counted runners are 1-8.

MACOS / WINDOWS (scratch-depth-x, written before the counted rounds; round 0d was the trial and is not counted)
12 terminals, dev build swapped in place, 18 reopens per runner: before, same (the same files as before, control) and next, 6 each, every order once. 6 clean runners each of macos-15, windows-2022, ubuntu-24.04.
PASS per system: 0 short in next; the 95 % t-interval of the 6 per-runner differences next - before includes 0 or ends <= +50 ms, and is no worse than same - before by more than that interval's own width. If the control's interval is wider than +-300 ms the run cannot decide and says so.

RESULT A `next` as of run 52227186281: at 30 terminals first text +237 ms [+147 +328], control -6 [-81 +69]. FAILS. Cause from the restore order: the visible pane attaches last, behind ~26 hidden ones that now each hand over 5,000 rows.
VERSION B of `next`, same rules and samples, judged alone: hidden panes connect only after the visible one has painted its first text (at most 1 s), one per 16 ms. A hidden pane that the user opens connects at once.

RESULT B: passes at 12, 30 and 60 (first text -119, -369, -752 ms; 0 short; echo and longest gap not worse). At 60 the background work ends 2.3 s later, because on slower runners 4 terminals ask after the 3 s for which a rebuilt history is kept.
VERSION C: kept for 10 s instead. Only 60 terminals can tell (at 12 and 30 every pane already reused it), so 8 new runners at 60, same rule. Also reported: how much later the background work ends.
