# MEASURE-0: off-main step 0 (slice 0)

Rig: `tests/tools/offmain-load-rig/` (README there). Results files: `measure-0-results/macos/` and `measure-0-results/windows/` (raw `results.ndjson`, `analysis.ndjson`, generated `summary-*.md`). Every number below comes from those files.

## Owner's key question: runtime vs Electron-only share of main's busy time, per workload

"Runtime" is work that moves to orcad: terminal/daemon streams, headless xterm, native-chat, agent hooks. "Electron-only" is what stays in main: shell JS plus Chromium/Electron native work outside V8. Values are % of the whole main thread's busy time, mean ± sd over 3 interleaved runs. "Busy % of wall" is how much of the time main was doing anything.

| workload                                                | macOS busy % of wall | macOS runtime / Electron-only % | Windows busy % of wall | Windows runtime / Electron-only % |
| ------------------------------------------------------- | -------------------- | ------------------------------- | ---------------------- | --------------------------------- |
| Idle, small (61 workspaces)                             | 3.5                  | 1 / 95                          | 0.6                    | 5 / 80                            |
| Idle, ~300                                              | 1.6                  | 6 / 66                          | 0.8                    | 7 / 80                            |
| Idle, ~1,900                                            | 5.1                  | 2 / 92                          | 0.8                    | 17 / 63                           |
| 10 storms + 5 chats, small                              | 12.7                 | 58 ± 5 / 33 ± 5                 | 8.1                    | 74 ± 13 / 16 ± 14                 |
| 10+5, ~300                                              | 11.7                 | 73 ± 12 / 15 ± 13               | 6.7                    | 90 ± 1 / 0.4                      |
| 10+5, ~1,900                                            | 9.9                  | 78 ± 14 / 10 ± 16               | 7.0                    | 87 ± 1 / 0.6                      |
| 10+5 + embedded browser on a real page, small           | 13.5                 | 59 ± 10 / 32 ± 11               | 8.0                    | 75 ± 12 / 17 ± 14                 |
| same, ~300                                              | 11.0                 | 71 ± 14 / 18 ± 16               | 6.9                    | 89 ± 2 / 0.6                      |
| same, ~1,900                                            | 10.8                 | 78 ± 14 / 10 ± 16               | 7.5                    | 85 ± 5 / 5 ± 6                    |
| 25 storms + 25 chats, small                             | 33.0                 | 76 ± 6 / 14 ± 6                 | 18.1                   | 84 ± 6 / 8 ± 7                    |
| Restore burst (25+25 running, relaunch, chats continue) | 33.4                 | 80 ± 4 / 14 ± 4                 | 16.0                   | 82 ± 7 / 10 ± 7                   |

The rest of each row is host work (about 1%) and unattributed V8/node internals (4-12%).

- **Under storms, runtime is 58-90% of main's busy time and Electron-only is 0-33%.** In absolute terms, Electron-only work is a roughly constant ~3% of wall on macOS; the runtime part is what grows with load.
- **At idle, main is almost not busy (1-5% of wall), and what little runs is mostly Chromium native.**
- **Independent macOS check:** a native `sample` of the whole main thread with probes off splits the storm windows 72% node+JS vs 28% Chromium native. The idle windows split 12-17% vs 83-88%.
- **Windows' Electron-only share is a lower bound.** Windows has no native sampler. Its native share is main-thread CPU minus V8-visible busy time, and that difference clamps to about 0 at ~300 and ~1,900 workspaces.

## Base latency (clean window: 10+5, no probes) and variance

Echo is a focused `cat` terminal, typed one key at a time and timed in the renderer.

| platform                                             | profile | echo p50 ms | echo p99 ms | echo max ms | p99 range over runs | main thread CPU % |
| ---------------------------------------------------- | ------- | ----------- | ----------- | ----------- | ------------------- | ----------------- |
| macOS (M-series, 18 cores, shared with other agents) | small   | 0.6 ± 0.2   | 11.8 ± 12.4 | 30.7 ± 22.7 | 3.2–26.0            | 13.1 ± 4.0        |
| Windows 11 x64 (windows 2)                           | small   | 1.6 ± 0.1   | 5.7 ± 1.3   | 8.4 ± 1.7   | 4.2–6.5             | 7.7 ± 2.2         |

Profiled 10+5 windows (probes on) across all profiles:

| platform | profile       | echo p50 ms | echo p99 ms             | echo max ms           |
| -------- | ------------- | ----------- | ----------------------- | --------------------- |
| macOS    | ~300 / ~1,900 | 0.6 / 0.6   | 10.1 ± 7.2 / 14.3 ± 6.3 | 196 ± 288 / 132 ± 94  |
| Windows  | ~300 / ~1,900 | 1.6 / 1.6   | 4.2 ± 0.8 / 5.7 ± 0.6   | 8.6 ± 1.8 / 7.7 ± 1.3 |

- The macOS tails are wide because of the main-idle gaps (below) and the shared machine's load.
- On the main side, keystroke handling is not the cost. Dispatch to daemon write is 0.0/0.1 ms (p50/p99) on both platforms. The wait is the echo coming back behind queued runtime work: p99 up to 68 ms under 25+25 on macOS.

## Budgets and "noticeable" thresholds (pinned)

- **The rule:** a budget is the larger of base mean + 2·sd and the floor. A change is "noticeable" only if it exceeds the budget in at least 2 of 3 interleaved runs. For the median it must also move by 16 ms or more; nothing sub-frame counts.

| metric (10+5, no probes, small)           | macOS budget                 | Windows budget | floor / noticeable                   |
| ----------------------------------------- | ---------------------------- | -------------- | ------------------------------------ |
| echo p50                                  | 16 ms                        | 16 ms          | +16 ms over base (base 0.6 / 1.6 ms) |
| echo p99                                  | 37 ms                        | 22 ms          | floor = base + 16 ms                 |
| echo max                                  | 77 ms                        | 50 ms          | floor 50 ms (the miss threshold)     |
| main thread CPU                           | 21%                          | 12%            | mean + 2·sd                          |
| idle main process CPU (5 min, probe-free) | 1.4% (small) / 1.9% (~1,900) | 1.6% / 2.2%    | mean + 2·sd                          |

## K0: share of slow echoes owned by work that stays in main

- **Miss:** an echo over 50 ms.
- **Classing:** each miss is classed by what main's CPU profile shows between the key and its echo.
- **"main-idle":** main was asleep for more than half of the miss, so no main work explains it (see the gap section).
- **What K0 counts:** misses whose dominant busy work is shell (Electron-only), i.e. what slice 1 cannot fix by moving runtime work out.
- The window with an injected stall is excluded.

| platform | misses | main-idle | runtime-dominated | gc / unowned | shell-dominated (K0)          | shell % of busy main inside misses |
| -------- | ------ | --------- | ----------------- | ------------ | ----------------------------- | ---------------------------------- |
| macOS    | 103    | 71        | 28                | 4            | **0 of 32 busy misses (0%)**  | 0.5%                               |
| Windows  | 15     | 2         | 11                | 0            | **2 of 13 busy misses (15%)** | 24%                                |

- **The two Windows shell-dominated misses:**
  - one in the restore burst: 100 ms of shell work;
  - one 1.7 s miss at ~1,900 workspaces with the browser split: 369 ms in `src/main/browser`, plus 1.8 s of main-idle. That single event is most of the 24%.
- **Attribution check:** the injected 200 ms stall is found as the dominant cause in 83 of 84 (macOS) and 85 of 85 (Windows) stall misses.
- **The main-idle misses are left out of K0's busy-time share,** as asked for gaps that are not main work. Whether a frontmost Orca sees them at all is in the next section.

## The 0.2–1.1 s silent gaps (main asleep)

- **What they are (macOS):** main-loop stalls of 100 ms or more. They happened in 25 of 69 non-stall windows on macOS; the longest was 3.2 s, in a ~1,900 browser window with the native sampler on. On Windows they happened in 7 of 71, with the longest 1.7 s.
- **Chromium trace:** during 501 ms and 558 ms gaps the browser main thread ran no task at all (`RunTask` slices). The renderer, GPU, compositor and IO threads kept running, and the IO thread posted work. The first main task after each gap is a 3.6–3.9 ms catch-up.
- **Native `sample`:** 96% of main's wait samples are the ordinary AppKit run-loop sleep (`nextEventMatchingMask` → `__CFRunLoopServiceMachPort` → `mach_msg2_trap`), with no blocking synchronous calls. Main is asleep and is not woken although work is pending.
- **Main's priority:** the hidden copy's main thread runs at priority 37. The owner's frontmost Orca runs at 47, and a visible background app (Discord) at 46.
- **App Nap:** blocking it (`powerSaveBlocker` 'prevent-app-suspension', on in every run) does not remove the gaps.
- **Tier lift A/B** (`taskpolicy -t 0 -l 0` on main, ABBA, small 10+5 plus idle, 4 runs):
  - gaps persist lifted (idle 548 / 435 ms, trace window 564 ms);
  - and default (idle 354 / 67 ms, trace window 504 ms);
  - priority stays 37.
  - Not the cause.

### Focused-window A/B (owner-approved, macOS, 08:17–08:27 UTC)

- **Setup:**
  - ABBA order: frontmost, hidden, hidden, frontmost.
  - 10 storms + 5 chats at ~300 workspaces, one 60 s profiled window each.
  - The test build ran with its own user-data dir and the mock keychain, never /Applications/Orca.app.
  - Frontmost runs launched without the background flag; the window was shown and activated (`app.focus({steal:true})`) before each window.
  - Every PID was recorded and closed by PID. No dialog appeared.
- **Measures:** every main-loop stall of 100 ms or more (a 10 ms tick), the focus log, and main's priority at the start and end of each window.

| run | mode      | focus during window | gaps ≥ 100 ms (length) | echo p50 / p99 / max ms | loop max ms | main priority start / end |
| --- | --------- | ------------------- | ---------------------- | ----------------------- | ----------- | ------------------------- |
| 0   | frontmost | focused throughout  | 0                      | 0.5 / 1.8 / 8.3         | 52          | 37 / 37                   |
| 1   | hidden    | not focused         | 1 (483 ms)             | 0.5 / 17.9 / 371.9      | 477         | 37 / 37                   |
| 2   | hidden    | not focused         | 0                      | 0.6 / 2.4 / 8.4         | 10          | 37 / 37                   |
| 3   | frontmost | focused throughout  | 0                      | 0.5 / 2.4 / 32.6        | 61          | 37 / 37                   |

- **Excluded from the table:** each window also logged one 159–185 ms stall before it started, which is the rig's own profiler start-up; it is left out.
- **Result:** 0 gaps in 2 min frontmost vs 1 gap (483 ms, echo max 372 ms) in 2 min hidden. That matches the batch rate: in the hidden ~300 10+5 windows, loop max ran 220 ± 299 ms. It points to the gaps being a hidden-copy effect, but 4 one-minute runs are too few to prove it.
- **Caveat:** even focused, the test copy's main thread stayed at priority 37. Playwright starts Electron directly rather than through LaunchServices, so it does not get the 47 of a user-launched frontmost app. A user's Orca is therefore scheduled at least as well as this frontmost copy.
- **Conclusion for K0 and the budgets:**
  - The gaps are not main busy time: no main work runs during them, runtime or Electron.
  - In this A/B they appeared only when the copy was hidden.
  - They are kept out of K0 and reported as a rig/hidden-launch effect. They stay visible in the results as the `main-idle` class.
  - The macOS echo max/p99 budgets above include them, so they are conservative.

## Slice 1 direction

**Scheduler.**

- No entry-point span over 50 ms occurs in any storm window on either platform; the longest are 34–53 ms daemon socket `data` events.
- The busy misses are therefore queues of short runtime tasks in front of the focused echo, not long tasks.
- Ordering focused input/echo ahead of background runtime work (or moving that runtime work off main) addresses them; breaking up long tasks would not.

## Startup, idle and Windows-specific

### Cold start

Times are ms since main start; macOS is mean ± sd.

| platform | profile | persistence-load-start                          | renderer-startup-hydration-done | session ready (rig clock) |
| -------- | ------- | ----------------------------------------------- | ------------------------------- | ------------------------- |
| macOS    | small   | 678                                             | 1557 ± 34                       | 3343 ± 47                 |
| macOS    | ~300    | 1340                                            | 3863 ± 1445                     | 5272 ± 1523               |
| macOS    | ~1,900  | 1005                                            | 5097 ± 2164                     | 5431 ± 2276               |
| Windows  | all     | 789–915 (fast runs) / 13,221–16,064 (slow runs) | 2,100–4,100 / 20,000–23,900     | 4.7–7.1 s / 23.7–26.0 s   |

- **Windows startup gap:** startup is bimodal. In 4 of 10 cold starts, app code began in under 1 s and the session was ready in 4.7–7.1 s. In 5 (once at small, once at ~300, three times at ~1,900 including the rerun), 13–16 s passed between main start and the first app milestone (`persistence-load-start`); one more took 3.6 s.
- **Where the slow starts go:** that time is in module loading. The startup CPU profile is dominated by `readFileUtf8` (40 s summed over the ~1,900 startups) and the CJS loader.
- **Likely cause:** cold or scanned file reads of the unpackaged build's `out/` and `node_modules`, a dev-build effect. It matters for slice 1 only as noise; it is worth a separate look with a packaged build.
- **Startup main work** splits into runtime (18–44% of V8-visible startup work), shell (3–14%) and unowned module loading (26–67%).

### Windows terminal.create

10 per run × 3 runs.

- Windows: p50 91 ms, p90 245 ms, max 367 ms. Rounds 0–1 were 67–100 ms; round 2 was 118–367 ms.
- macOS for comparison: p50 70, p90 106, max 115 ms.
- Main work during creates is mostly runtime (80% of V8-visible busy time on both platforms), led by `src/main/codex`, `src/main/daemon` and `src/main/runtime`.

### Idle (5 min, no input, probe-free)

| platform | profile               | main CPU %      | renderer CPU %  | main RSS MB     | renderer RSS MB | daemon tree RSS MB |
| -------- | --------------------- | --------------- | --------------- | --------------- | --------------- | ------------------ |
| macOS    | small / ~300 / ~1,900 | 1.2 / 1.5 / 1.7 | 1.2 / 1.3 / 1.2 | 363 / 333 / 411 | 462 / 475 / 544 | 118 / 112 / 119    |
| Windows  | small / ~300 / ~1,900 | 1.2 / 1.7 / 2.2 | 0.4 / 0.7 / 1.3 | 301 / 305 / 333 | 871 / 842 / 938 | 325 / 430 / 438    |

## Background load

- **macOS:** the Mac is shared with other agents. A 5 s sampler recorded total CPU, other processes' CPU and free memory beside every window (`measure-0-results/macos/machine-load.ndjson`, joined in `summary-mac.md`).
  - Other processes averaged 7–52% of all cores; 28 of 81 windows are flagged HEAVY (20% or more).
  - Free memory often read below 100 MB.
- **Load moves the tails, not the split.** 25+25: echo p99 178 ms in round 0 (others 44%) vs 12 ms (others 7%) and 15 ms (others 28%) in the other two. Restore burst p99: 54 and 169 ms in the heavy rounds vs 15 ms in the light one.
  - The runtime share of busy time stays within its spread: 25+25 is 83% heavy vs 72% light.
- **Windows (windows 2):** the sampler recorded only the first small round (others 4–12% of cores, none heavy). It then stopped writing; the same unescaped control byte in a process command line that crashed one run probably broke it.
  - The rest of the Windows batch has no load record. Its p99s are tight (3–13 ms outside the restore burst and stall), so heavy load is not visible in the latencies.

## Notes

- **g16** was stopped part-way as a duplicate Windows 11 x64 machine (same OS class as windows 2), at the coordinator's request. Its processes were stopped by PID and its build outputs removed.
- **Linux is missing:** no paired Linux machine was available.
- **Agents are synthetic stubs through the real paths:**
  - chats use the real native-chat launch with an absolute `claude` override pointing at `streaming-claude-stub.cjs` (stream-json, 20 deltas/s, a tool call every 4 s);
  - storm terminals run `storm-output.mjs` (24 KB/s of coloured log lines) in real daemon PTYs;
  - no real agent or account was used.
- **Aborted and rerun runs:**
  - macOS pilots before the batch, and the App Nap A/B, are in `~/orca-lanes/offmain-step0-rig/aborted`, `napab` and `pilot*`, and are not in these tables.
  - Windows: two pre-batch attempts were aborted (Ctrl+C left their daemons running; I stopped those by PID) and moved aside.
  - Windows batch round 1 at ~1,900 failed when the rig's process-table read hit a raw control byte in another process's command line. It was fixed (`83d00c94483`) and the run repeated, so p1900 has 4 records for idle and startup (the failed run's early windows) and 3 for the rest.
- **windows 2 cleanup:** the scratch clone `C:\Users\neil\offmain-step0-scratch` is deleted and my two terminals there are closed. The final PID check showed two recorded PIDs alive, but both numbers had been reused by unrelated processes started later: an Edge crash handler and another agent's QA bash. I left them alone.
- **macOS cleanup:** all rig PIDs are stopped (`rig-pid-check` shows none alive in all three work roots) and the load sampler is stopped.
- **Scratch branch:** `scratch/offmain-step0-rig` on origin holds the rig and these results; the SHA is in the worker_done message. No PR was opened and nothing went to main. **Delete the branch when done.**
