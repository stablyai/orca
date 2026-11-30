## Base metrics per workload (mean ± sd across runs)

| profile | window               | runs | echo p50 ms | echo p99 ms  | echo max ms    | loop p99 ms | loop max ms   | main thread CPU % | main process CPU % |
| ------- | -------------------- | ---- | ----------- | ------------ | -------------- | ----------- | ------------- | ----------------- | ------------------ |
| small   | idle                 | 3    | n/a         | n/a          | n/a            | 34.3 ± 0.3  | 116.4 ± 98.4  | 0.6 ± 0.0         | 1.3 ± 0.2          |
| small   | idle-native          | 3    | n/a         | n/a          | n/a            | 16.8 ± 0.3  | 18.9 ± 1.7    | 0.7 ± 0.3         | 1.3 ± 0.4          |
| small   | idle-profiled        | 3    | n/a         | n/a          | n/a            | 16.1 ± 0.0  | 16.7 ± 0.2    | 2.7 ± 0.7         | 5.8 ± 1.2          |
| small   | restore-burst        | 3    | 2.6 ± 0.2   | 52.9 ± 10.9  | 239.3 ± 75.5   | 17.9 ± 0.2  | 215.3 ± 57.8  | 25.7 ± 7.0        | 35.4 ± 7.8         |
| small   | s10x5                | 3    | 1.7 ± 0.1   | 3.9 ± 0.7    | 96.4 ± 140.4   | 17.1 ± 0.1  | 120.5 ± 122.8 | 19.1 ± 7.4        | 28.8 ± 9.3         |
| small   | s10x5-browser        | 3    | 1.5 ± 0.1   | 4.1 ± 0.6    | 8.3 ± 4.0      | 16.7 ± 0.6  | 21.1 ± 5.3    | 16.7 ± 5.2        | 24.8 ± 6.3         |
| small   | s10x5-native         | 3    | 1.6 ± 0.1   | 5.3 ± 1.6    | 7.3 ± 1.6      | 17.3 ± 0.2  | 34.2 ± 20.9   | 6.7 ± 1.5         | 10.8 ± 3.1         |
| small   | s10x5-noprobe        | 3    | 1.6 ± 0.1   | 5.7 ± 1.3    | 8.4 ± 1.7      | 17.1 ± 0.1  | 26.4 ± 9.8    | 7.7 ± 2.2         | 11.7 ± 2.9         |
| small   | s10x5-stall200       | 3    | 1.7 ± 0.2   | 190.8 ± 14.1 | 206.7 ± 1.8    | 17.1 ± 0.0  | 215.1 ± 1.1   | 25.8 ± 6.4        | 34.5 ± 7.2         |
| small   | s10x5-trace          | 3    | 1.6 ± 0.1   | 5.8 ± 0.8    | 7.3 ± 0.7      | 17.2 ± 0.6  | 21.0 ± 1.4    | 7.0 ± 1.7         | 11.4 ± 3.6         |
| small   | s25x25               | 3    | 2.5 ± 0.1   | 5.8 ± 0.7    | 25.4 ± 8.5     | 16.7 ± 0.7  | 35.3 ± 28.1   | 32.5 ± 9.9        | 53.0 ± 10.9        |
| small   | startup              | 3    | n/a         | n/a          | n/a            | 38.7 ± 19.3 | 423.7 ± 496.4 | n/a               | n/a                |
| small   | terminal-create      | 3    | n/a         | n/a          | n/a            | 19.6 ± 5.9  | 45.6 ± 34.3   | 22.7 ± 1.4        | 28.3 ± 7.1         |
| p300    | idle                 | 3    | n/a         | n/a          | n/a            | 33.8 ± 0.3  | 64.9 ± 27.9   | 0.8 ± 0.4         | 1.7 ± 0.7          |
| p300    | idle-native          | 3    | n/a         | n/a          | n/a            | 16.9 ± 0.0  | 18.0 ± 0.2    | 1.3 ± 1.0         | 2.2 ± 1.1          |
| p300    | idle-profiled        | 3    | n/a         | n/a          | n/a            | 16.1 ± 0.1  | 16.7 ± 0.2    | 2.7 ± 0.4         | 6.3 ± 0.9          |
| p300    | s10x5                | 3    | 1.6 ± 0.1   | 4.2 ± 0.8    | 8.6 ± 1.8      | 16.8 ± 0.5  | 18.6 ± 1.2    | 18.1 ± 3.2        | 27.8 ± 3.8         |
| p300    | s10x5-browser        | 3    | 1.6 ± 0.1   | 7.5 ± 5.1    | 15.0 ± 13.9    | 17.1 ± 0.2  | 18.7 ± 0.1    | 16.8 ± 4.7        | 26.3 ± 5.4         |
| p300    | s10x5-browser-native | 3    | 1.6 ± 0.1   | 6.8 ± 1.3    | 10.5 ± 3.6     | 17.3 ± 0.0  | 24.4 ± 5.8    | 6.9 ± 2.6         | 10.4 ± 2.7         |
| p300    | startup              | 3    | n/a         | n/a          | n/a            | 34.2 ± 17.6 | 401.2 ± 459.9 | n/a               | n/a                |
| p1900   | idle                 | 4    | n/a         | n/a          | n/a            | 34.0 ± 1.0  | 69.9 ± 55.3   | 0.8 ± 0.2         | 2.2 ± 0.1          |
| p1900   | idle-native          | 3    | n/a         | n/a          | n/a            | 16.7 ± 0.1  | 18.4 ± 0.7    | 1.3 ± 0.5         | 2.9 ± 1.2          |
| p1900   | idle-profiled        | 4    | n/a         | n/a          | n/a            | 16.0 ± 0.1  | 16.7 ± 0.3    | 2.8 ± 0.5         | 6.4 ± 0.8          |
| p1900   | s10x5                | 3    | 1.6 ± 0.1   | 5.7 ± 0.6    | 7.7 ± 1.3      | 17.0 ± 0.1  | 19.6 ± 3.0    | 17.4 ± 7.8        | 26.7 ± 9.5         |
| p1900   | s10x5-browser        | 3    | 1.6 ± 0.1   | 6.5 ± 1.4    | 598.2 ± 1010.0 | 16.6 ± 0.4  | 598.4 ± 973.0 | 19.8 ± 7.8        | 30.9 ± 10.3        |
| p1900   | s10x5-browser-native | 3    | 1.5 ± 0.1   | 5.7 ± 1.2    | 9.0 ± 1.1      | 17.0 ± 0.4  | 21.9 ± 1.6    | 8.7 ± 1.6         | 14.1 ± 3.3         |
| p1900   | startup              | 4    | n/a         | n/a          | n/a            | 16.2 ± 4.1  | 638.5 ± 326.6 | n/a               | n/a                |

## Runtime vs Electron-only, % of the whole main thread's busy time (mean ± sd across runs)

Whole main thread = V8-visible work (CPU profile) + Chromium/Electron native work outside V8. Native comes from `sample` on macOS (the matching `*-native` window) and from main-thread CPU minus V8 busy elsewhere. GC is split by who allocated (sampling heap profile). "Unattributed" is V8 native frames and node internals with no Orca caller.

| profile | window        | main busy % of wall | runtime %   | Electron-only % (shell JS + Chromium native) | of which Chromium native % | host %    | unattributed % |
| ------- | ------------- | ------------------- | ----------- | -------------------------------------------- | -------------------------- | --------- | -------------- |
| small   | idle-profiled | 0.6 ± 0.0           | 5.0 ± 4.9   | 79.8 ± 9.9                                   | 78.2 ± 9.6                 | 1.3 ± 0.4 | 13.9 ± 4.7     |
| small   | restore-burst | 16.0 ± 1.1          | 81.6 ± 6.6  | 9.9 ± 7.4                                    | 8.5 ± 7.4                  | 1.9 ± 0.5 | 6.6 ± 0.6      |
| small   | s10x5         | 8.1 ± 1.3           | 74.4 ± 12.5 | 16.1 ± 13.9                                  | 15.8 ± 13.8                | 0.9 ± 0.5 | 8.6 ± 1.0      |
| small   | s10x5-browser | 8.0 ± 1.2           | 74.9 ± 12.1 | 16.7 ± 13.9                                  | 16.1 ± 14.0                | 0.9 ± 0.2 | 7.6 ± 1.5      |
| small   | s25x25        | 18.1 ± 1.2          | 84.3 ± 5.9  | 7.9 ± 6.5                                    | 7.6 ± 6.6                  | 0.6 ± 0.1 | 7.2 ± 0.6      |
| p300    | idle-profiled | 0.8 ± 0.4           | 6.6 ± 0.5   | 79.6 ± 3.0                                   | 78.1 ± 3.6                 | 1.1 ± 0.5 | 12.8 ± 2.6     |
| p300    | s10x5         | 6.7 ± 0.0           | 89.8 ± 0.6  | 0.4 ± 0.1                                    | 0.0 ± 0.0                  | 1.1 ± 0.2 | 8.6 ± 0.7      |
| p300    | s10x5-browser | 6.9 ± 0.1           | 89.4 ± 1.8  | 0.6 ± 0.2                                    | 0.0 ± 0.0                  | 0.9 ± 0.1 | 9.1 ± 1.6      |
| p1900   | idle-profiled | 0.8 ± 0.1           | 17.0 ± 5.7  | 62.5 ± 7.9                                   | 60.4 ± 8.3                 | 2.2 ± 1.5 | 18.3 ± 3.0     |
| p1900   | s10x5         | 7.0 ± 0.6           | 87.3 ± 0.6  | 0.6 ± 0.1                                    | 0.0 ± 0.0                  | 1.4 ± 0.3 | 10.6 ± 0.3     |
| p1900   | s10x5-browser | 7.5 ± 0.1           | 84.5 ± 5.1  | 4.7 ± 6.3                                    | 0.0 ± 0.0                  | 1.4 ± 0.3 | 9.5 ± 1.0      |

## Main busy split, V8-visible work (JS + GC + V8 native), % of busy (mean across runs)

| profile | window          | V8 busy % of wall | runtime     | shell     | host        | gc         | native     | unowned     | rig       | injected   | GC by allocator (runtime/shell/host %) |
| ------- | --------------- | ----------------- | ----------- | --------- | ----------- | ---------- | ---------- | ----------- | --------- | ---------- | -------------------------------------- |
| small   | idle-profiled   | 0.1 ± 0.1         | 9.9 ± 0.6   | 8.4 ± 4.2 | 6.2 ± 2.0   | 9.4 ± 10.6 | 54.4 ± 5.5 | 9.1 ± 0.8   | 2.5 ± 1.0 | 0.0 ± 0.0  | 100 / 0 / 0                            |
| small   | restore-burst   | 14.7 ± 0.8        | 85.5 ± 0.8  | 1.5 ± 0.1 | 1.9 ± 0.3   | 2.7 ± 0.2  | 3.3 ± 0.7  | 3.8 ± 0.2   | 1.2 ± 0.1 | 0.0 ± 0.0  | 95 ± 1 / 3 ± 1 / 3 ± 0                 |
| small   | s10x5           | 6.9 ± 0.1         | 82.7 ± 0.7  | 0.4 ± 0.2 | 1.0 ± 0.4   | 4.0 ± 0.9  | 5.9 ± 0.8  | 4.1 ± 0.5   | 1.8 ± 0.1 | 0.0 ± 0.0  | 100 ± 0 / 0 ± 0 / 0 ± 0                |
| small   | s10x5-browser   | 6.7 ± 0.1         | 83.5 ± 0.2  | 0.7 ± 0.1 | 0.9 ± 0.1   | 4.3 ± 0.4  | 4.7 ± 0.4  | 4.2 ± 0.4   | 1.7 ± 0.1 | 0.0 ± 0.0  | 98 ± 3 / 0 ± 0 / 2 ± 3                 |
| small   | s10x5-stall200  | 16.1 ± 0.3        | 32.6 ± 1.0  | 0.1 ± 0.1 | 0.3 ± 0.1   | 3.0 ± 0.0  | 2.4 ± 0.2  | 1.7 ± 0.2   | 1.3 ± 0.1 | 58.5 ± 1.1 | 99 ± 1 / 0 ± 0 / 1 ± 1                 |
| small   | s25x25          | 16.9 ± 1.0        | 85.3 ± 0.5  | 0.4 ± 0.0 | 0.6 ± 0.1   | 4.9 ± 0.2  | 4.4 ± 0.2  | 3.2 ± 0.1   | 1.1 ± 0.2 | 0.0 ± 0.0  | 100 ± 0 / 0 ± 0 / 0 ± 0                |
| small   | startup         | 55.5 ± 26.9       | 22.7 ± 11.5 | 5.2 ± 1.4 | 20.4 ± 10.5 | 1.1 ± 0.8  | 3.1 ± 2.3  | 47.2 ± 25.6 | 0.3 ± 0.2 | 0.0 ± 0.0  | 59 ± 2 / 17 ± 1 / 25 ± 2               |
| small   | terminal-create | 13.7 ± 4.6        | 79.6 ± 6.4  | 0.2 ± 0.2 | 4.5 ± 1.7   | 7.0 ± 2.9  | 5.8 ± 1.8  | 2.5 ± 1.1   | 0.4 ± 0.2 | 0.0 ± 0.0  | 98 ± 3 / 0 ± 0 / 2 ± 3                 |
| p300    | idle-profiled   | 0.2 ± 0.1         | 25.2 ± 3.9  | 6.5 ± 1.8 | 4.7 ± 2.1   | 3.8 ± 0.3  | 45.8 ± 1.1 | 9.6 ± 2.9   | 4.4 ± 1.5 | 0.0 ± 0.0  | 100 ± 0 / 0 ± 0 / 0 ± 0                |
| p300    | s10x5           | 6.8 ± 0.0         | 84.2 ± 0.7  | 0.4 ± 0.1 | 1.1 ± 0.2   | 4.3 ± 0.5  | 4.6 ± 0.4  | 3.9 ± 0.4   | 1.5 ± 0.3 | 0.0 ± 0.0  | 99 ± 1 / 1 ± 1 / 0 ± 0                 |
| p300    | s10x5-browser   | 7.0 ± 0.2         | 83.9 ± 2.5  | 0.6 ± 0.2 | 0.8 ± 0.1   | 4.3 ± 0.3  | 4.8 ± 0.6  | 4.1 ± 1.0   | 1.4 ± 0.4 | 0.0 ± 0.0  | 97 ± 1 / 1 ± 1 / 2 ± 1                 |
| p300    | startup         | 54.1 ± 24.0       | 29.7 ± 13.4 | 5.3 ± 1.6 | 17.8 ± 5.3  | 1.1 ± 0.8  | 4.0 ± 2.8  | 41.8 ± 23.8 | 0.3 ± 0.3 | 0.0 ± 0.0  | 72 ± 1 / 11 ± 0 / 17 ± 2               |
| p1900   | idle-profiled   | 0.3 ± 0.1         | 34.2 ± 6.1  | 5.1 ± 0.4 | 3.2 ± 0.9   | 9.1 ± 4.6  | 38.2 ± 5.4 | 7.3 ± 1.8   | 3.0 ± 1.0 | 0.0 ± 0.0  | 76 ± 28 / 0 ± 0 / 24 ± 28              |
| p1900   | s10x5           | 7.1 ± 0.6         | 82.8 ± 1.5  | 0.5 ± 0.1 | 1.4 ± 0.3   | 3.1 ± 1.1  | 6.5 ± 0.5  | 3.9 ± 0.6   | 1.7 ± 0.4 | 0.0 ± 0.0  | 99 ± 1 / 1 ± 1 / 0 ± 0                 |
| p1900   | s10x5-browser   | 7.7 ± 0.1         | 79.4 ± 4.1  | 4.6 ± 6.2 | 1.3 ± 0.3   | 3.7 ± 0.8  | 5.3 ± 0.6  | 4.0 ± 0.4   | 1.7 ± 0.2 | 0.0 ± 0.0  | 98 ± 2 / 1 ± 1 / 1 ± 1                 |
| p1900   | startup         | 72.0 ± 13.0       | 18.3 ± 6.3  | 3.2 ± 0.7 | 9.3 ± 0.7   | 0.5 ± 0.4  | 1.9 ± 1.3  | 66.5 ± 7.7  | 0.1 ± 0.1 | 0.0 ± 0.0  | 79 ± 1 / 8 ± 1 / 13 ± 1                |

## Whole main thread (macOS `sample`, probes off): node+JS vs Chromium/Electron native, % of non-idle samples

| profile | window | runs | non-idle % of wall | node+JS % | Chromium-native % | main thread CPU % (ps) |
| ------- | ------ | ---- | ------------------ | --------- | ----------------- | ---------------------- |

## Focused echoes over 50 ms: what main ran between the key and its echo

| profile | window          | keys | misses | dominant class (count)         | miss ms by class (sum over runs)                                                                                          |
| ------- | --------------- | ---- | ------ | ------------------------------ | ------------------------------------------------------------------------------------------------------------------------- |
| small   | idle-profiled   | 0    | 0      | -                              | -                                                                                                                         |
| small   | restore-burst   | 1179 | 12     | runtime-background 11, shell 1 | runtime-background 1269, shell 100, unowned 97, runtime-own 42, idle 9, rig 6, native 6, host 6, gc 4                     |
| small   | s10x5           | 1572 | 1      | main-idle 1                    | idle 244, runtime-own 7, runtime-background 5, native 1                                                                   |
| small   | s10x5-browser   | 1567 | 0      | -                              | -                                                                                                                         |
| small   | s10x5-stall200  | 1447 | 85     | injected 85                    | injected 11524, runtime-background 312, gc 176, runtime-own 141, rig 126, idle 65, native 57, unowned 14, host 3, shell 1 |
| small   | s25x25          | 1555 | 0      | -                              | -                                                                                                                         |
| small   | startup         | 0    | 0      | -                              | -                                                                                                                         |
| small   | terminal-create | 0    | 0      | -                              | -                                                                                                                         |
| p300    | idle-profiled   | 0    | 0      | -                              | -                                                                                                                         |
| p300    | s10x5           | 1561 | 0      | -                              | -                                                                                                                         |
| p300    | s10x5-browser   | 1570 | 0      | -                              | -                                                                                                                         |
| p300    | startup         | 0    | 0      | -                              | -                                                                                                                         |
| p1900   | idle-profiled   | 0    | 0      | -                              | -                                                                                                                         |
| p1900   | s10x5           | 1584 | 0      | -                              | -                                                                                                                         |
| p1900   | s10x5-browser   | 1541 | 2      | main-idle 1, shell 1           | idle 1819, shell 369, runtime-background 23, runtime-own 12, unowned 2, host 1, gc 1, rig 1, native 1                     |
| p1900   | startup         | 0    | 0      | -                              | -                                                                                                                         |

K0 (all windows except the injected stall): 15 misses; 2 had main asleep for most of the miss (main-idle: no main work explains them); of the other 13, 2 dominated by shell work; shell is 24.0% of the busy main time inside miss windows.

## Main-side keystroke path (ms, mean of per-run p50 / p99)

| profile | window         | key leaves renderer → main dispatch | main dispatch → daemon write | main dispatch → echo forwarded | echo forwarded → renderer |
| ------- | -------------- | ----------------------------------- | ---------------------------- | ------------------------------ | ------------------------- |
| small   | restore-burst  | -0.2 ± 0.4 / 36.1 ± 6.2             | 0.0 ± 0.0 / 0.1 ± 0.0        | 1.4 ± 0.2 / 25.5 ± 12.3        | 0.9 ± 0.4 / 2.6 ± 0.4     |
| small   | s10x5          | -0.6 ± 0.7 / 1.6 ± 0.4              | 0.0 ± 0.0 / 0.1 ± 0.0        | 0.9 ± 0.1 / 2.4 ± 0.4          | 1.2 ± 0.7 / 1.4 ± 0.8     |
| small   | s10x5-browser  | -0.4 ± 0.8 / 1.1 ± 0.3              | 0.0 ± 0.0 / 0.1 ± 0.0        | 0.7 ± 0.2 / 2.4 ± 0.4          | 1.2 ± 0.7 / 2.3 ± 1.4     |
| small   | s10x5-stall200 | -0.6 ± 0.7 / 184.5 ± 15.3           | 0.0 ± 0.0 / 0.1 ± 0.0        | 0.8 ± 0.1 / 7.2 ± 0.7          | 1.2 ± 0.7 / 2.8 ± 1.2     |
| small   | s25x25         | -0.3 ± 1.0 / 2.6 ± 0.5              | 0.0 ± 0.0 / 0.1 ± 0.0        | 1.4 ± 0.1 / 3.8 ± 0.5          | 1.2 ± 0.7 / 1.4 ± 0.7     |
| p300    | s10x5          | -0.1 ± 0.5 / 1.6 ± 0.5              | 0.0 ± 0.0 / 0.1 ± 0.0        | 0.8 ± 0.2 / 2.4 ± 0.8          | 0.8 ± 0.4 / 2.0 ± 1.0     |
| p300    | s10x5-browser  | -0.2 ± 0.5 / 1.5 ± 0.6              | 0.0 ± 0.0 / 0.1 ± 0.0        | 0.9 ± 0.1 / 5.9 ± 5.4          | 0.8 ± 0.5 / 1.5 ± 0.6     |
| p1900   | s10x5          | -0.6 ± 0.4 / 1.1 ± 0.7              | 0.0 ± 0.0 / 0.1 ± 0.0        | 0.8 ± 0.1 / 2.2 ± 0.3          | 1.2 ± 0.4 / 4.8 ± 0.6     |
| p1900   | s10x5-browser  | -0.5 ± 0.6 / 0.9 ± 0.5              | 0.0 ± 0.0 / 0.1 ± 0.0        | 0.9 ± 0.1 / 3.9 ± 1.5          | 1.2 ± 0.4 / 1.7 ± 0.7     |

## Idle (5 min, no input): CPU % and RSS MB by process role (mean ± sd)

| profile | main CPU % | renderer CPU % | helpers CPU % | daemon tree CPU % | main RSS MB | renderer RSS MB | helpers RSS MB | daemon tree RSS MB | main RSS peak MB |
| ------- | ---------- | -------------- | ------------- | ----------------- | ----------- | --------------- | -------------- | ------------------ | ---------------- |
| small   | 1.2 ± 0.2  | 0.4 ± 0.0      | 0.1 ± 0.1     | 0.1 ± 0.0         | 301 ± 18    | 871 ± 77        | 447 ± 31       | 325 ± 19           | 358 ± 94         |
| p300    | 1.7 ± 0.7  | 0.7 ± 0.3      | 0.2 ± 0.1     | 0.3 ± 0.1         | 305 ± 16    | 842 ± 73        | 542 ± 30       | 430 ± 14           | 353 ± 62         |
| p1900   | 2.2 ± 0.0  | 1.3 ± 1.7      | 0.2 ± 0.0     | 0.3 ± 0.1         | 333 ± 16    | 938 ± 51        | 554 ± 21       | 438 ± 12           | 344 ± 11         |

## Startup milestones (ms since main start; mean ± sd)

| profile | phase   | session-ready ms (rig clock) | store-loaded | did-finish-load | first-window-startup-services-ready | local-pty-startup-ready | renderer-session-get-done | renderer-startup-hydration-done |
| ------- | ------- | ---------------------------- | ------------ | --------------- | ----------------------------------- | ----------------------- | ------------------------- | ------------------------------- |
| small   | cold    | 11073 ± 10978                | 5941 ± 8858  | 6944 ± 9811     | 6889 ± 9506                         | 6889 ± 9506             | 7797 ± 10632              | 8501 ± 10823                    |
| small   | restore | 27189 ± 4637                 | 18145 ± 3081 | 20431 ± 3535    | 19858 ± 3470                        | 19858 ± 3470            | 22635 ± 4109              | 24775 ± 4365                    |
| p300    | cold    | 12622 ± 11671                | 5680 ± 8300  | 6789 ± 9343     | 6717 ± 9097                         | 6717 ± 9097             | 7722 ± 10379              | 10219 ± 11854                   |
| p1900   | cold    | 21816 ± 6837                 | 11670 ± 5403 | 13314 ± 6155    | 12955 ± 5741                        | 12955 ± 5741            | 14655 ± 6741              | 19781 ± 6921                    |

## Longest entry-point spans (all runs)

- small / restore-burst: interval:anonymous 47ms
- small / s10x5-browser: sock:Pipe:fd-1 45ms
- small / s25x25: timeout:anonymous 43ms
- small / startup: immediate:anonymous 17ms
- p1900 / s10x5: sock:Pipe:fd-1 53ms
- p1900 / startup: invoke:runtime:syncWindowGraph 36ms; invoke:runtime:syncWindowGraph 36ms; invoke:runtime:syncWindowGraph 34ms; invoke:runtime:syncWindowGraph 34ms; invoke:session:patch-entries 16ms

## Top main busy sources (sum of runs, ms)

- small / idle-profiled: native - 140; gc - 28; shell src/main/diagnostics 15; unowned node:internal/timers 9; runtime src/main/ports 7; runtime src/main/ipc 6; rig rig-probe 6; host src/main/git 5; host src/main/startup 4; host src/main/observability 3
- small / restore-burst: runtime src/main/runtime 7367; runtime node_modules/@xterm/headless 1976; runtime src/main/claude 1881; runtime src/main/provider-process 1257; runtime src/main/daemon 1202; runtime src/main/native-chat 957; native - 672; gc - 549; runtime src/main/ipc 457; runtime src/main/utility-worker-host 421
- small / s10x5: runtime src/main/runtime 4989; runtime src/main/native-chat 1362; runtime node_modules/@xterm/headless 1047; runtime src/main/daemon 781; native - 736; runtime src/main/utility-worker-host 539; gc - 497; runtime src/main/claude 381; runtime src/main/ipc 330; runtime src/main/agent-hooks 278
- small / s10x5-browser: runtime src/main/runtime 4718; runtime src/main/native-chat 1240; runtime node_modules/@xterm/headless 1223; runtime src/main/daemon 871; native - 569; gc - 525; runtime src/main/utility-worker-host 520; runtime src/main/ipc 365; runtime src/main/claude 344; runtime src/main/agent-hooks 279
- small / s10x5-stall200: injected rig 16910; runtime src/main/runtime 4591; runtime src/main/native-chat 1137; runtime node_modules/@xterm/headless 1094; gc - 862; runtime src/main/daemon 713; native - 692; runtime src/main/utility-worker-host 513; rig rig-probe 384; runtime src/main/ipc 337
- small / s25x25: runtime src/main/runtime 11323; runtime src/main/native-chat 4215; runtime node_modules/@xterm/headless 2523; runtime src/main/utility-worker-host 2244; runtime src/main/daemon 1529; gc - 1506; native - 1353; runtime src/main/claude 1133; runtime src/main/agent-hooks 963; runtime src/main/ipc 753
- small / startup: unowned readFileUtf8 14589; host src/main/ipc 1197; runtime src/main/runtime 1113; unowned node:internal/modules/cjs/loader 968; host src/main/startup 544; unowned internalModuleStat 413; runtime src/main/skills 281; host src/main/preflight 251; runtime src/main/ipc 251; native - 244
- small / terminal-create: runtime src/main/codex 325; runtime src/main/daemon 267; runtime src/main/runtime 167; runtime src/main/pi 97; gc - 95; native - 74; runtime src/shared/shell 58; runtime src/main/persistence 58; runtime src/main/opencode 44; runtime src/main/ipc 35
- p300 / idle-profiled: native - 135; runtime src/main/ipc 36; runtime src/main/ports 17; rig rig-probe 13; gc - 11; shell src/main/diagnostics 11; runtime src/main/native-chat 8; runtime src/main/runtime 5; host src/main/git 5; unowned node:internal/timers 5
- p300 / s10x5: runtime src/main/runtime 4948; runtime src/main/native-chat 1215; runtime node_modules/@xterm/headless 1126; runtime src/main/daemon 849; native - 571; runtime src/main/utility-worker-host 554; gc - 529; runtime src/main/ipc 429; runtime src/main/claude 370; runtime src/main/agent-hooks 289
- p300 / s10x5-browser: runtime src/main/runtime 5094; runtime src/main/native-chat 1284; runtime node_modules/@xterm/headless 1228; runtime src/main/daemon 775; native - 613; gc - 544; runtime src/main/utility-worker-host 541; runtime src/main/ipc 417; runtime src/main/claude 379; runtime src/main/agent-hooks 316
- p300 / startup: unowned readFileUtf8 13565; runtime src/main/runtime 1872; host src/main/ipc 1324; unowned node:internal/modules/cjs/loader 908; host src/main/startup 619; host src/main/preflight 503; runtime src/main/ipc 431; native - 397; unowned internalModuleStat 355; runtime src/main/skills 335
- p1900 / idle-profiled: native - 285; runtime src/main/ipc 128; runtime src/main/ports 89; gc - 73; shell src/main/diagnostics 23; rig rig-probe 22; unowned node:internal/timers 13; host src/main/startup 11; runtime src/main/runtime 10; runtime src/main/native-chat 10
- p1900 / s10x5: runtime src/main/runtime 4682; runtime src/main/native-chat 1317; runtime node_modules/@xterm/headless 1174; native - 835; runtime src/main/daemon 828; runtime src/main/ipc 669; runtime src/main/utility-worker-host 551; gc - 404; runtime src/main/claude 376; runtime src/main/agent-hooks 312
- p1900 / s10x5-browser: runtime src/main/runtime 4848; runtime src/main/native-chat 1308; runtime node_modules/@xterm/headless 1132; runtime src/main/daemon 921; runtime src/main/ipc 740; native - 738; shell src/main/browser 589; runtime src/main/utility-worker-host 537; gc - 517; runtime src/main/claude 416
- p1900 / startup: unowned readFileUtf8 40373; runtime src/main/runtime 4644; host src/main/ipc 2434; runtime src/main/ipc 1585; unowned node:internal/modules/cjs/loader 1370; host src/main/startup 1355; unowned internalModuleStat 972; native - 970; host src/main/core-desktop 662; runtime src/main/persistence 643

Ranges (min–max across runs) of echo p99 per window: small/idle n/a; small/idle-native n/a; small/idle-profiled n/a; small/restore-burst 40.3–59.5; small/s10x5 3.3–4.6; small/s10x5-browser 3.4–4.6; small/s10x5-native 4.3–7.1; small/s10x5-noprobe 4.2–6.5; small/s10x5-stall200 177.6–205.6; small/s10x5-trace 5.3–6.8; small/s25x25 5.2–6.5; small/startup n/a; small/terminal-create n/a; p300/idle n/a; p300/idle-native n/a; p300/idle-profiled n/a; p300/s10x5 3.7–5.1; p300/s10x5-browser 4.0–13.4; p300/s10x5-browser-native 5.4–7.9; p300/startup n/a; p1900/idle n/a; p1900/idle-native n/a; p1900/idle-profiled n/a; p1900/s10x5 5.2–6.3; p1900/s10x5-browser 5.2–8.0; p1900/s10x5-browser-native 4.6–6.9; p1900/startup n/a

## Background load during each window (other processes, % of all cores; free memory)

Heavy = other processes averaged 20% or more of all cores during the window. "missing" = the sampler was not running yet.

| profile | round | window               | others CPU % avg / max | total CPU % avg | free MB min | flag | echo p99 | main busy split runtime % |
| ------- | ----- | -------------------- | ---------------------- | --------------- | ----------- | ---- | -------- | ------------------------- |
| small   | 0     | idle                 | 5.3 / 15.0             | 5.4             | 4634        |      | -        | -                         |
| small   | 1     | idle                 | missing                | missing         | missing     | -    | -        | -                         |
| small   | 2     | idle                 | missing                | missing         | missing     | -    | -        | -                         |
| small   | 0     | idle-native          | 7.7 / 18.1             | 7.8             | 1963        |      | -        | -                         |
| small   | 1     | idle-native          | missing                | missing         | missing     | -    | -        | -                         |
| small   | 2     | idle-native          | missing                | missing         | missing     | -    | -        | -                         |
| small   | 0     | idle-profiled        | 12.2 / 26.8            | 12.5            | 3345        |      | -        | 2.4                       |
| small   | 1     | idle-profiled        | missing                | missing         | missing     | -    | -        | 2.0                       |
| small   | 2     | idle-profiled        | missing                | missing         | missing     | -    | -        | 10.7                      |
| small   | 0     | restore-burst        | 10.3 / 21.7            | 15.1            | 453         |      | 40.3     | 78.8                      |
| small   | 1     | restore-burst        | missing                | missing         | missing     | -    | 58.8     | 89.1                      |
| small   | 2     | restore-burst        | missing                | missing         | missing     | -    | 59.5     | 76.8                      |
| small   | 0     | s10x5                | 11.6 / 28.7            | 15.1            | 164         |      | 4.6      | 69.3                      |
| small   | 1     | s10x5                | missing                | missing         | missing     | -    | 3.7      | 88.7                      |
| small   | 2     | s10x5                | missing                | missing         | missing     | -    | 3.3      | 65.4                      |
| small   | 0     | s10x5-browser        | 7.3 / 15.8             | 10.4            | 6466        |      | 4.6      | 69.0                      |
| small   | 1     | s10x5-browser        | missing                | missing         | missing     | -    | 3.4      | 88.7                      |
| small   | 2     | s10x5-browser        | missing                | missing         | missing     | -    | 4.2      | 66.9                      |
| small   | 0     | s10x5-native         | 4.3 / 7.2              | 5.6             | 5945        |      | 7.1      | -                         |
| small   | 1     | s10x5-native         | missing                | missing         | missing     | -    | 4.3      | -                         |
| small   | 2     | s10x5-native         | missing                | missing         | missing     | -    | 4.4      | -                         |
| small   | 0     | s10x5-noprobe        | 7.5 / 15.0             | 9.3             | 458         |      | 6.5      | -                         |
| small   | 1     | s10x5-noprobe        | missing                | missing         | missing     | -    | 6.5      | -                         |
| small   | 2     | s10x5-noprobe        | missing                | missing         | missing     | -    | 4.2      | -                         |
| small   | 0     | s10x5-stall200       | 7.4 / 14.1             | 10.8            | 10267       |      | 177.6    | -                         |
| small   | 1     | s10x5-stall200       | missing                | missing         | missing     | -    | 189.1    | -                         |
| small   | 2     | s10x5-stall200       | missing                | missing         | missing     | -    | 205.6    | -                         |
| small   | 0     | s10x5-trace          | 8.5 / 32.5             | 9.8             | 5124        |      | 6.8      | -                         |
| small   | 1     | s10x5-trace          | missing                | missing         | missing     | -    | 5.4      | -                         |
| small   | 2     | s10x5-trace          | missing                | missing         | missing     | -    | 5.3      | -                         |
| small   | 0     | s25x25               | 5.3 / 7.2              | 12.4            | 2333        |      | 5.6      | 81.3                      |
| small   | 1     | s25x25               | missing                | missing         | missing     | -    | 6.5      | 91.1                      |
| small   | 2     | s25x25               | missing                | missing         | missing     | -    | 5.2      | 80.6                      |
| small   | 0     | startup              | 7.5 / 7.5              | 8.0             | 5016        |      | -        | -                         |
| small   | 1     | startup              | missing                | missing         | missing     | -    | -        | -                         |
| small   | 2     | startup              | missing                | missing         | missing     | -    | -        | -                         |
| small   | 0     | terminal-create      | 5.3 / 5.3              | 6.9             | 2277        |      | -        | -                         |
| small   | 1     | terminal-create      | missing                | missing         | missing     | -    | -        | -                         |
| small   | 2     | terminal-create      | missing                | missing         | missing     | -    | -        | -                         |
| p300    | 0     | idle                 | missing                | missing         | missing     | -    | -        | -                         |
| p300    | 1     | idle                 | missing                | missing         | missing     | -    | -        | -                         |
| p300    | 2     | idle                 | missing                | missing         | missing     | -    | -        | -                         |
| p300    | 0     | idle-native          | missing                | missing         | missing     | -    | -        | -                         |
| p300    | 1     | idle-native          | missing                | missing         | missing     | -    | -        | -                         |
| p300    | 2     | idle-native          | missing                | missing         | missing     | -    | -        | -                         |
| p300    | 0     | idle-profiled        | missing                | missing         | missing     | -    | -        | 6.1                       |
| p300    | 1     | idle-profiled        | missing                | missing         | missing     | -    | -        | 7.0                       |
| p300    | 2     | idle-profiled        | missing                | missing         | missing     | -    | -        | 6.6                       |
| p300    | 0     | s10x5                | missing                | missing         | missing     | -    | 5.1      | 90.0                      |
| p300    | 1     | s10x5                | missing                | missing         | missing     | -    | 3.7      | 89.1                      |
| p300    | 2     | s10x5                | missing                | missing         | missing     | -    | 3.7      | 90.4                      |
| p300    | 0     | s10x5-browser        | missing                | missing         | missing     | -    | 5.2      | 91.3                      |
| p300    | 1     | s10x5-browser        | missing                | missing         | missing     | -    | 13.4     | 87.6                      |
| p300    | 2     | s10x5-browser        | missing                | missing         | missing     | -    | 4        | 89.2                      |
| p300    | 0     | s10x5-browser-native | missing                | missing         | missing     | -    | 7.1      | -                         |
| p300    | 1     | s10x5-browser-native | missing                | missing         | missing     | -    | 5.4      | -                         |
| p300    | 2     | s10x5-browser-native | missing                | missing         | missing     | -    | 7.9      | -                         |
| p300    | 0     | startup              | 5.3 / 5.3              | 5.6             | 7901        |      | -        | -                         |
| p300    | 1     | startup              | missing                | missing         | missing     | -    | -        | -                         |
| p300    | 2     | startup              | missing                | missing         | missing     | -    | -        | -                         |
| p1900   | 0     | idle                 | missing                | missing         | missing     | -    | -        | -                         |
| p1900   | 1     | idle                 | missing                | missing         | missing     | -    | -        | -                         |
| p1900   | 2     | idle                 | missing                | missing         | missing     | -    | -        | -                         |
| p1900   | 1     | idle                 | missing                | missing         | missing     | -    | -        | -                         |
| p1900   | 0     | idle-native          | missing                | missing         | missing     | -    | -        | -                         |
| p1900   | 2     | idle-native          | missing                | missing         | missing     | -    | -        | -                         |
| p1900   | 1     | idle-native          | missing                | missing         | missing     | -    | -        | -                         |
| p1900   | 0     | idle-profiled        | missing                | missing         | missing     | -    | -        | 12.2                      |
| p1900   | 1     | idle-profiled        | missing                | missing         | missing     | -    | -        | 15.0                      |
| p1900   | 2     | idle-profiled        | missing                | missing         | missing     | -    | -        | 15.6                      |
| p1900   | 1     | idle-profiled        | missing                | missing         | missing     | -    | -        | 25.2                      |
| p1900   | 0     | s10x5                | missing                | missing         | missing     | -    | 5.6      | 87.4                      |
| p1900   | 2     | s10x5                | missing                | missing         | missing     | -    | 5.2      | 86.7                      |
| p1900   | 1     | s10x5                | missing                | missing         | missing     | -    | 6.3      | 87.8                      |
| p1900   | 0     | s10x5-browser        | missing                | missing         | missing     | -    | 8        | 86.5                      |
| p1900   | 2     | s10x5-browser        | missing                | missing         | missing     | -    | 5.2      | 88.2                      |
| p1900   | 1     | s10x5-browser        | missing                | missing         | missing     | -    | 6.3      | 78.7                      |
| p1900   | 0     | s10x5-browser-native | missing                | missing         | missing     | -    | 6.9      | -                         |
| p1900   | 2     | s10x5-browser-native | missing                | missing         | missing     | -    | 5.5      | -                         |
| p1900   | 1     | s10x5-browser-native | missing                | missing         | missing     | -    | 4.6      | -                         |
| p1900   | 0     | startup              | missing                | missing         | missing     | -    | -        | -                         |
| p1900   | 1     | startup              | missing                | missing         | missing     | -    | -        | -                         |
| p1900   | 2     | startup              | missing                | missing         | missing     | -    | -        | -                         |
| p1900   | 1     | startup              | missing                | missing         | missing     | -    | -        | -                         |
