# The window's memory after heavy output: v1.4.324 against main. Written before any run of this part.
WHY      In the DESKTOP rounds of lab/mem (12 runners) the window's renderer held a median of about 260 MB 6.5 min after 3 x seq 1 1000000 on main df685fdae38, and about 172 MB on v1.4.324. All of it private.
BUILDS   r324 = the published app. m27 = the published adhoc of df685fdae38. now, now2 = main 64251819ec0 twice (identical-build control). pre51 / post51 = parent of #86051 (467e42b6568) and #86051 itself (3e2a08ec327).
         now, pre51 and post51 are built from source and put into the m27 package (out/main, out/preload, out/renderer); native parts stay those of m27. The Node daemon in all.
RUNNERS  4 on x64 and 4 on arm64, all builds on each runner, order rotated by runner. At most 8 jobs.
SESSION  5 terminals, the first four idle; 60 s idle; 3 x seq 1 1000000 in the fifth; readings 10 s, 60 s and 390 s after it, for r324, m27, now and now2 also 1200 s after it. Then a forced full garbage collection (LIVE = what is really in use).
         Then the other four terminals each print 6000 coloured lines of 100 characters and a forced collection again: (new - old) / 4 is the size of one full terminal. Then quit, start, 60 s, forced collection: what the window holds after a restart.
READ     smaps of the renderer (own = Anonymous) and Runtime.getHeapUsage (used, total, backing stores), which starts no collection.
RELEASED A session has released when the renderer holds 195 MB or less (in the rounds before: released 189 or less, not released 207 or more).
RULES    1 REAL    the higher level is confirmed for a build if it released at 390 s in at most 3 of 8 runners and r324 in at least 7 of 8.
         2 LASTING if the same still holds at 1200 s. If main has then released in at least 7 of 8, it is LATER, not lasting.
         3 KEPT    main keeps more only if LIVE is more than 5 MB higher than r324 in at least 7 of 8 runners; otherwise the difference is garbage that was not collected.
         4 CAUSE   #86051 is the cause if pre51 meets the r324 side of rule 1 and post51 the main side. If pre51 already fails, the search goes between 3876b1899dc and 467e42b6568; if post51 still releases, between post51 and m27.
         5 CONTROL now and now2 must be on the same side in rule 1 and within 5 MB (median of the pairs) on LIVE, else nothing is concluded for `now`.
         Lost sessions are reported and not replaced unless the script was at fault.
         After the x64 trial (short waits, not counted): no change to rules or script. Known limit: the lab draws terminals without the GPU (terminalGpuAcceleration off), so every row is page elements; most users have the GPU on.

GPU PART. Written after run 52313789042 (terminals drawn without the GPU) and before any run of this part.
WHY      Users mostly have GPU drawing. Is the higher level there too, on the PUBLISHED v1.4.325?
BUILDS   r324 and r325 = the published apps, r325b = the same r325 files again (control), pre51 / post51 as before. "@gpu" = terminalGpuAcceleration on, drawn by software GL on the runner; without it: off. r325 also runs with it off.
         Same session, same readings, 4 x64 + 4 arm64 runners, order rotated. A @gpu session counts only if the terminals have canvases and no page rows.
RELEASED The levels may differ with the GPU on, so: released = the renderer holds at most 50 MB more than its own LIVE in the same session. (On run 52313789042 this gives the same answer as 195 MB in 48 of 48 sessions; checked before this run.)
RULES    G1 REAL     r325@gpu released at 390 s in at most 3 of 8 and r324@gpu in at least 7 of 8. If r325@gpu released in at least 7 of 8: users with GPU drawing don't have it. In between: open.
         G2 LASTING  the same at 1200 s.
         G3 SIZE     median of the per-runner differences r325@gpu - r324@gpu of the renderer at 390 s and 1200 s, and the same without the GPU for r325 against r324's 8 values of run 52313789042 (other runners, so only a rough figure).
         G4 CAUSE    #86051 as in rule 4, with this measure.
         G5 CONTROL  r325@gpu and r325b@gpu on the same side of G1 and within 5 MB (median of the pairs) on LIVE.
CHANGED before any counted GPU run (trial 52334984106 was cancelled: the script waited for page rows, which GPU drawing doesn't have; no reading was taken from it):
         The GPU process is read on its own. All rules here judge the window's renderer; its JS heap (reserved, used) is reported beside it. The software GL's memory in the GPU process is only reported, never added.
         With GPU drawing a command counts as finished when the shell has written its file and 2 s have passed.
NORMAL   A second shape, "~": moderate output now and then. 5 terminals; for 20 minutes one command every 20 s, in turn in the first four: 3000 coloured lines of 80 characters, every sixth time 30000. A reading every 2 minutes, just before the next command. Then nothing: readings after 60 s and 390 s, then LIVE.
         Arms r324@gpu, r325@gpu, r325b@gpu (control), on the same 8 runners as the flood.
RULES    N1 IN USE   level = median of the readings from minute 12 to 20, per runner. AFFECTED if r325 is more than 20 MB above r324 on at least 7 of 8; NOT AFFECTED if it is more than 20 MB above on at most 1 of 8 and the median difference is 10 MB or less; otherwise open.
         N2 AFTER    the same limits for the reading 390 s after the last output.
         N3 CONTROL  r325b gives the same answer, and the median of the pairs differs by at most 10 MB, else that part is open.

MAC PART. Written after the trial 52336073930 (shortened waits, not counted; it showed GPU drawing at the default setting through Apple's virtual Metal device) and before any counted Mac run.
BUILDS   The published v1.4.324 and v1.4.325 (arm64), signed files as downloaded, updates blocked for both. Default drawing setting. Memory = `footprint` of the window's renderer; JS heap, main and GPU process are reported beside it, never added.
SIZE     4 Macs, on each: 2 flood and 2 normal sessions of each version, 8 sessions per version and shape, order rotated by Mac. Why repeats: within one normal session of the trial the renderer moved between 242 and 351 MB. The steps "full terminal" and "after a restart" are left out to save Mac time.
         If Mac jobs of others are waiting at the start, fewer Macs; then the counts below are read as shares (7 of 8 = all but one).
M1 FLOOD Released at 390 s = at most 50 MB above its own LIVE. REAL on Macs if v1.4.325 released in at most 3 of 8 and v1.4.324 in at least 7 of 8. NO DIFFERENCE if the counts differ by at most 1. Otherwise open. The medians and their difference are given in each case.
M2 USE   Level = median of the readings from minute 12 to 20. Per Mac: mean of v1.4.325's two sessions minus mean of v1.4.324's two. AFFECTED if above 20 MB on 4 of 4 Macs. NOT AFFECTED if the median of the four is 10 MB or less and at most one is above 20 MB. Otherwise open.
M3 AFTER The same as M2 for the reading 390 s after the last output.
M4 NOISE Difference between the two sessions of the same version on the same Mac: median and largest, per shape. If its median is above 40 MB, M2 and M3 are open whatever they say.
LIMIT    A virtual GPU on a hosted Mac, not a user's. Windows with hardware drawing is untested.
         Trials 52335306764 (Linux, both shapes, waits shortened) and 52336073930 (Mac) worked; no rule or limit was changed after them. Counted runs start now.
