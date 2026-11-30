## Base metrics per workload (mean ± sd across runs)

| profile | window        | runs | echo p50 ms | echo p99 ms | echo max ms   | loop p99 ms | loop max ms   | main thread CPU % | main process CPU % |
| ------- | ------------- | ---- | ----------- | ----------- | ------------- | ----------- | ------------- | ----------------- | ------------------ |
| small   | idle          | 4    | n/a         | n/a         | n/a           | 24.0 ± 0.6  | 351.3 ± 205.3 | 0.7 ± 0.2         | 1.7 ± 0.4          |
| small   | s10x5         | 4    | 0.6 ± 0.1   | 4.3 ± 2.0   | 32.5 ± 27.2   | 2.0 ± 0.2   | 23.6 ± 11.6   | 14.7 ± 1.8        | 22.9 ± 2.7         |
| small   | s10x5-noprobe | 4    | 0.6 ± 0.1   | 5.9 ± 6.0   | 45.6 ± 16.6   | 2.2 ± 0.3   | 58.3 ± 44.3   | 12.6 ± 1.1        | 19.0 ± 1.3         |
| small   | s10x5-trace   | 4    | 0.7 ± 0.3   | 9.7 ± 9.9   | 276.9 ± 278.1 | 2.5 ± 0.7   | 286.7 ± 286.8 | 14.1 ± 3.5        | 21.3 ± 5.7         |
| small   | startup       | 4    | n/a         | n/a         | n/a           | 9.8 ± 1.4   | 139.7 ± 31.3  | n/a               | n/a                |

## Runtime vs Electron-only, % of the whole main thread's busy time (mean ± sd across runs)

Whole main thread = V8-visible work (CPU profile) + Chromium/Electron native work outside V8. Native comes from `sample` on macOS (the matching `*-native` window) and from main-thread CPU minus V8 busy elsewhere. GC is split by who allocated (sampling heap profile). "Unattributed" is V8 native frames and node internals with no Orca caller.

| profile | window | main busy % of wall | runtime %  | Electron-only % (shell JS + Chromium native) | of which Chromium native % | host %    | unattributed % |
| ------- | ------ | ------------------- | ---------- | -------------------------------------------- | -------------------------- | --------- | -------------- |
| small   | s10x5  | 12.5 ± 1.1          | 60.8 ± 4.0 | 29.3 ± 4.7                                   | 29.1 ± 4.7                 | 0.5 ± 0.0 | 9.5 ± 1.3      |

## Main busy split, V8-visible work (JS + GC + V8 native), % of busy (mean across runs)

| profile | window  | V8 busy % of wall | runtime    | shell      | host       | gc        | native    | unowned    | rig       | injected  | GC by allocator (runtime/shell/host %) |
| ------- | ------- | ----------------- | ---------- | ---------- | ---------- | --------- | --------- | ---------- | --------- | --------- | -------------------------------------- |
| small   | s10x5   | 9.0 ± 1.2         | 81.6 ± 1.6 | 0.3 ± 0.0  | 0.6 ± 0.1  | 2.9 ± 1.1 | 6.2 ± 0.6 | 7.0 ± 0.7  | 1.4 ± 0.2 | 0.0 ± 0.0 | 100 ± 0 / 0 ± 0 / 0 ± 0                |
| small   | startup | 40.2 ± 3.5        | 27.4 ± 1.5 | 13.6 ± 0.8 | 11.8 ± 1.0 | 2.6 ± 0.1 | 3.1 ± 0.4 | 41.1 ± 2.1 | 0.4 ± 0.1 | 0.0 ± 0.0 | 59 ± 4 / 16 ± 3 / 25 ± 3               |

## Whole main thread (macOS `sample`, probes off): node+JS vs Chromium/Electron native, % of non-idle samples

| profile | window | runs | non-idle % of wall | node+JS % | Chromium-native % | main thread CPU % (ps) |
| ------- | ------ | ---- | ------------------ | --------- | ----------------- | ---------------------- |

## Focused echoes over 50 ms: what main ran between the key and its echo

| profile | window  | keys | misses | dominant class (count) | miss ms by class (sum over runs) |
| ------- | ------- | ---- | ------ | ---------------------- | -------------------------------- |
| small   | s10x5   | 2216 | 1      | main-idle 1            | idle 50, runtime-background 1    |
| small   | startup | 0    | 0      | -                      | -                                |

K0 (all windows except the injected stall): 1 misses; 1 had main asleep for most of the miss (main-idle: no main work explains them); of the other 0, 0 dominated by shell work; shell is 0.0% of the busy main time inside miss windows.

## Main-side keystroke path (ms, mean of per-run p50 / p99)

| profile | window | key leaves renderer → main dispatch | main dispatch → daemon write | main dispatch → echo forwarded | echo forwarded → renderer |
| ------- | ------ | ----------------------------------- | ---------------------------- | ------------------------------ | ------------------------- |
| small   | s10x5  | 0.1 ± 0.1 / 0.5 ± 0.1               | 0.0 ± 0.0 / 0.1 ± 0.1        | 0.3 ± 0.0 / 3.8 ± 2.3          | 0.1 ± 0.1 / 0.3 ± 0.1     |

## Idle (5 min, no input): CPU % and RSS MB by process role (mean ± sd)

| profile | main CPU % | renderer CPU % | helpers CPU % | daemon tree CPU % | main RSS MB | renderer RSS MB | helpers RSS MB | daemon tree RSS MB | main RSS peak MB |
| ------- | ---------- | -------------- | ------------- | ----------------- | ----------- | --------------- | -------------- | ------------------ | ---------------- |
| small   | 1.7 ± 0.4  | 1.3 ± 0.1      | 0.3 ± 0.1     | 0.3 ± 0.1         | 272 ± 42    | 414 ± 32        | 173 ± 5        | 112 ± 3            | 578 ± 77         |

## Startup milestones (ms since main start; mean ± sd)

| profile | phase | session-ready ms (rig clock) | store-loaded | did-finish-load | first-window-startup-services-ready | local-pty-startup-ready | renderer-session-get-done | renderer-startup-hydration-done |
| ------- | ----- | ---------------------------- | ------------ | --------------- | ----------------------------------- | ----------------------- | ------------------------- | ------------------------------- |
| small   | cold  | 3824 ± 399                   | 984 ± 219    | 1498 ± 295      | 1673 ± 240                          | 1673 ± 240              | 1846 ± 369                | 2079 ± 401                      |

## Longest entry-point spans (all runs)

## Top main busy sources (sum of runs, ms)

- small / s10x5: runtime src/main/runtime 8349; runtime src/main/daemon 2164; runtime node_modules/@xterm/headless 2093; runtime src/main/native-chat 1676; native - 1335; runtime src/main/claude 783; runtime src/main/ipc 640; runtime src/main/utility-worker-host 627; gc - 610; runtime src/main/agent-hooks 375
- small / startup: unowned node:internal/modules/cjs/loader 876; unowned readFileUtf8 786; shell src/main/window 349; runtime src/main/persistence 293; runtime src/main/runtime 288; native - 176; runtime src/main/codex 174; unowned file:///Users/jinwoo/orca/workspaces/orca/offmain-step0-meas 160; gc - 152; runtime src/main/skills 144

Ranges (min–max across runs) of echo p99 per window: small/idle n/a; small/s10x5 1.9–6.2; small/s10x5-noprobe 2.2–14.8; small/s10x5-trace 3.0–24.4; small/startup n/a

## Background load during each window (other processes, % of all cores; free memory)

Heavy = other processes averaged 20% or more of all cores during the window. "missing" = the sampler was not running yet.

| profile | round | window        | others CPU % avg / max | total CPU % avg | free MB min | flag | echo p99 | main busy split runtime % |
| ------- | ----- | ------------- | ---------------------- | --------------- | ----------- | ---- | -------- | ------------------------- |
| small   | 0     | idle          | missing                | missing         | missing     | -    | -        | -                         |
| small   | 1     | idle          | missing                | missing         | missing     | -    | -        | -                         |
| small   | 2     | idle          | missing                | missing         | missing     | -    | -        | -                         |
| small   | 3     | idle          | missing                | missing         | missing     | -    | -        | -                         |
| small   | 0     | s10x5         | missing                | missing         | missing     | -    | 5.7      | 59.9                      |
| small   | 1     | s10x5         | missing                | missing         | missing     | -    | 6.2      | 64.6                      |
| small   | 2     | s10x5         | missing                | missing         | missing     | -    | 3.3      | 63.1                      |
| small   | 3     | s10x5         | missing                | missing         | missing     | -    | 1.9      | 55.6                      |
| small   | 0     | s10x5-noprobe | missing                | missing         | missing     | -    | 2.2      | -                         |
| small   | 1     | s10x5-noprobe | missing                | missing         | missing     | -    | 14.8     | -                         |
| small   | 2     | s10x5-noprobe | missing                | missing         | missing     | -    | 2.7      | -                         |
| small   | 3     | s10x5-noprobe | missing                | missing         | missing     | -    | 3.8      | -                         |
| small   | 0     | s10x5-trace   | missing                | missing         | missing     | -    | 24.4     | -                         |
| small   | 1     | s10x5-trace   | missing                | missing         | missing     | -    | 5.2      | -                         |
| small   | 2     | s10x5-trace   | missing                | missing         | missing     | -    | 6.2      | -                         |
| small   | 3     | s10x5-trace   | missing                | missing         | missing     | -    | 3        | -                         |
| small   | 0     | startup       | missing                | missing         | missing     | -    | -        | -                         |
| small   | 1     | startup       | missing                | missing         | missing     | -    | -        | -                         |
| small   | 2     | startup       | missing                | missing         | missing     | -    | -        | -                         |
| small   | 3     | startup       | missing                | missing         | missing     | -    | -        | -                         |
