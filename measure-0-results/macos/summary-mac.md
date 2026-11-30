## Base metrics per workload (mean ± sd across runs)

| profile | window               | runs | echo p50 ms | echo p99 ms  | echo max ms   | loop p99 ms | loop max ms     | main thread CPU % | main process CPU % |
| ------- | -------------------- | ---- | ----------- | ------------ | ------------- | ----------- | --------------- | ----------------- | ------------------ |
| small   | idle                 | 3    | n/a         | n/a          | n/a           | 22.6 ± 0.4  | 653.2 ± 816.2   | 0.5 ± 0.1         | 1.2 ± 0.1          |
| small   | idle-native          | 3    | n/a         | n/a          | n/a           | 3.4 ± 0.5   | 17.0 ± 6.3      | 1.6 ± 0.1         | 2.7 ± 0.2          |
| small   | idle-profiled        | 3    | n/a         | n/a          | n/a           | 1.3 ± 0.1   | 82.9 ± 119.1    | 3.7 ± 0.2         | 6.5 ± 0.3          |
| small   | restore-burst        | 3    | 0.9 ± 0.4   | 79.5 ± 80.1  | 275.1 ± 246.1 | 5.7 ± 3.1   | 224.3 ± 269.7   | 37.9 ± 11.5       | 52.4 ± 16.6        |
| small   | s10x5                | 3    | 0.5 ± 0.1   | 8.3 ± 8.3    | 87.9 ± 70.5   | 2.1 ± 0.2   | 85.4 ± 108.3    | 14.1 ± 3.4        | 22.2 ± 5.2         |
| small   | s10x5-browser        | 3    | 0.5 ± 0.1   | 8.1 ± 4.0    | 55.0 ± 39.1   | 2.1 ± 0.2   | 50.9 ± 24.8     | 15.0 ± 2.7        | 23.3 ± 4.0         |
| small   | s10x5-native         | 3    | 0.9 ± 0.2   | 6.1 ± 2.0    | 110.5 ± 169.3 | 3.1 ± 0.4   | 148.7 ± 222.2   | 11.0 ± 0.7        | 16.7 ± 1.1         |
| small   | s10x5-noprobe        | 3    | 0.6 ± 0.2   | 11.8 ± 12.4  | 30.7 ± 22.7   | 2.5 ± 0.7   | 22.5 ± 2.5      | 13.1 ± 4.0        | 20.0 ± 5.7         |
| small   | s10x5-stall200       | 3    | 0.5 ± 0.1   | 186.0 ± 13.4 | 469.2 ± 464.9 | 2.0 ± 0.1   | 401.1 ± 343.7   | 22.8 ± 2.3        | 30.8 ± 3.6         |
| small   | s10x5-trace          | 3    | 0.7 ± 0.4   | 16.1 ± 19.4  | 62.6 ± 61.5   | 2.8 ± 1.2   | 57.0 ± 40.8     | 13.3 ± 3.4        | 20.1 ± 4.6         |
| small   | s25x25               | 3    | 1.2 ± 1.0   | 68.4 ± 95.2  | 378.1 ± 576.6 | 3.3 ± 1.4   | 330.3 ± 535.3   | 37.1 ± 12.9       | 59.8 ± 21.5        |
| small   | startup              | 3    | n/a         | n/a          | n/a           | 8.0 ± 1.9   | 119.4 ± 29.6    | n/a               | n/a                |
| small   | terminal-create      | 3    | n/a         | n/a          | n/a           | 4.9 ± 2.1   | 40.8 ± 16.8     | 32.9 ± 6.7        | 34.3 ± 6.9         |
| p300    | idle                 | 3    | n/a         | n/a          | n/a           | 23.5 ± 0.2  | 328.3 ± 218.7   | 0.7 ± 0.1         | 1.5 ± 0.3          |
| p300    | idle-native          | 3    | n/a         | n/a          | n/a           | 3.4 ± 1.7   | 482.1 ± 754.6   | 2.2 ± 0.7         | 3.7 ± 1.2          |
| p300    | idle-profiled        | 3    | n/a         | n/a          | n/a           | 2.6 ± 1.4   | 461.5 ± 396.4   | 4.6 ± 1.2         | 8.3 ± 2.3          |
| p300    | s10x5                | 3    | 0.6 ± 0.1   | 10.1 ± 7.2   | 196.3 ± 288.3 | 2.2 ± 0.3   | 220.6 ± 298.6   | 15.8 ± 2.4        | 24.7 ± 3.0         |
| p300    | s10x5-browser        | 3    | 0.6 ± 0.1   | 8.0 ± 8.5    | 243.1 ± 146.4 | 2.3 ± 0.7   | 323.3 ± 136.3   | 14.8 ± 2.1        | 23.0 ± 3.9         |
| p300    | s10x5-browser-native | 3    | 0.9 ± 0.1   | 6.2 ± 0.9    | 303.7 ± 317.3 | 2.8 ± 0.2   | 319.1 ± 279.0   | 10.7 ± 0.6        | 16.1 ± 0.8         |
| p300    | startup              | 3    | n/a         | n/a          | n/a           | 16.3 ± 4.8  | 214.2 ± 87.8    | n/a               | n/a                |
| p1900   | idle                 | 3    | n/a         | n/a          | n/a           | 22.8 ± 0.9  | 265.6 ± 184.7   | 0.8 ± 0.1         | 1.7 ± 0.1          |
| p1900   | idle-native          | 3    | n/a         | n/a          | n/a           | 3.2 ± 0.9   | 20.3 ± 6.7      | 2.0 ± 0.3         | 3.6 ± 0.6          |
| p1900   | idle-profiled        | 3    | n/a         | n/a          | n/a           | 1.7 ± 0.4   | 122.9 ± 135.7   | 4.2 ± 0.3         | 7.6 ± 0.4          |
| p1900   | s10x5                | 3    | 0.6 ± 0.1   | 14.3 ± 6.3   | 131.9 ± 93.6  | 2.4 ± 0.4   | 134.1 ± 109.9   | 14.8 ± 1.5        | 23.5 ± 2.4         |
| p1900   | s10x5-browser        | 3    | 0.6 ± 0.1   | 6.4 ± 0.5    | 41.7 ± 28.6   | 2.2 ± 0.2   | 43.0 ± 6.8      | 16.0 ± 2.2        | 25.3 ± 4.4         |
| p1900   | s10x5-browser-native | 3    | 1.2 ± 0.3   | 25.8 ± 32.0  | 255.2 ± 193.9 | 4.5 ± 2.0   | 1201.1 ± 1776.0 | 12.6 ± 1.1        | 19.3 ± 1.9         |
| p1900   | startup              | 3    | n/a         | n/a          | n/a           | 12.1 ± 2.0  | 194.2 ± 140.4   | n/a               | n/a                |

## Runtime vs Electron-only, % of the whole main thread's busy time (mean ± sd across runs)

Whole main thread = V8-visible work (CPU profile) + Chromium/Electron native work outside V8. Native comes from `sample` on macOS (the matching `*-native` window) and from main-thread CPU minus V8 busy elsewhere. GC is split by who allocated (sampling heap profile). "Unattributed" is V8 native frames and node internals with no Orca caller.

| profile | window        | main busy % of wall | runtime %   | Electron-only % (shell JS + Chromium native) | of which Chromium native % | host %    | unattributed % |
| ------- | ------------- | ------------------- | ----------- | -------------------------------------------- | -------------------------- | --------- | -------------- |
| small   | idle-profiled | 3.5 ± 0.4           | 0.9 ± 0.3   | 94.6 ± 0.7                                   | 94.4 ± 0.6                 | 0.3 ± 0.2 | 4.2 ± 0.5      |
| small   | restore-burst | 33.4 ± 12.0         | 80.0 ± 4.1  | 13.5 ± 4.0                                   | 13.1 ± 4.0                 | 0.8 ± 0.2 | 5.7 ± 0.5      |
| small   | s10x5         | 12.7 ± 3.9          | 57.7 ± 4.7  | 33.1 ± 5.1                                   | 33.0 ± 5.1                 | 0.5 ± 0.1 | 8.7 ± 1.5      |
| small   | s10x5-browser | 13.5 ± 2.0          | 58.5 ± 10.0 | 32.0 ± 11.2                                  | 31.6 ± 11.2                | 0.5 ± 0.1 | 9.0 ± 1.5      |
| small   | s25x25        | 33.0 ± 11.9         | 75.7 ± 6.3  | 14.3 ± 6.3                                   | 14.1 ± 6.3                 | 0.4 ± 0.1 | 9.5 ± 0.7      |
| p300    | idle-profiled | 1.6 ± 1.5           | 5.9 ± 4.4   | 65.6 ± 24.8                                  | 64.9 ± 25.2                | 0.9 ± 0.6 | 27.7 ± 19.9    |
| p300    | s10x5         | 11.7 ± 3.2          | 72.9 ± 11.5 | 15.1 ± 12.8                                  | 14.9 ± 12.9                | 0.5 ± 0.1 | 11.5 ± 1.2     |
| p300    | s10x5-browser | 11.0 ± 0.5          | 70.9 ± 14.0 | 18.3 ± 15.5                                  | 17.8 ± 15.5                | 0.5 ± 0.1 | 10.2 ± 1.3     |
| p1900   | idle-profiled | 5.1 ± 1.0           | 2.2 ± 0.9   | 91.5 ± 1.7                                   | 91.4 ± 1.7                 | 0.3 ± 0.0 | 6.0 ± 0.8      |
| p1900   | s10x5         | 9.9 ± 1.0           | 78.4 ± 13.6 | 9.5 ± 16.1                                   | 9.3 ± 16.0                 | 0.6 ± 0.1 | 11.5 ± 2.3     |
| p1900   | s10x5-browser | 10.8 ± 0.5          | 78.0 ± 13.8 | 9.5 ± 15.7                                   | 8.9 ± 15.5                 | 0.7 ± 0.2 | 11.9 ± 1.8     |

## Main busy split, V8-visible work (JS + GC + V8 native), % of busy (mean across runs)

| profile | window          | V8 busy % of wall | runtime    | shell      | host       | gc         | native     | unowned    | rig       | injected   | GC by allocator (runtime/shell/host %) |
| ------- | --------------- | ----------------- | ---------- | ---------- | ---------- | ---------- | ---------- | ---------- | --------- | ---------- | -------------------------------------- |
| small   | idle-profiled   | 0.2 ± 0.0         | 8.3 ± 0.6  | 2.7 ± 0.7  | 3.1 ± 0.8  | 11.0 ± 1.3 | 66.9 ± 0.4 | 6.6 ± 0.4  | 1.3 ± 0.4 | 0.0 ± 0.0  | 60 ± 35 / 17 ± 30 / 23 ± 39            |
| small   | restore-burst   | 29.4 ± 10.7       | 88.1 ± 1.1 | 0.4 ± 0.1  | 0.9 ± 0.2  | 3.4 ± 0.2  | 3.4 ± 0.4  | 3.1 ± 0.4  | 0.7 ± 0.2 | 0.0 ± 0.0  | 99 ± 0 / 1 ± 0 / 1 ± 0                 |
| small   | s10x5           | 8.6 ± 2.2         | 81.0 ± 2.9 | 0.3 ± 0.1  | 0.8 ± 0.1  | 3.9 ± 1.5  | 6.1 ± 1.2  | 6.7 ± 1.0  | 1.3 ± 0.2 | 0.0 ± 0.0  | 99 ± 1 / 0 ± 0 / 1 ± 1                 |
| small   | s10x5-browser   | 9.3 ± 2.0         | 81.0 ± 1.5 | 0.6 ± 0.1  | 0.7 ± 0.1  | 3.2 ± 0.3  | 6.1 ± 0.6  | 7.0 ± 0.8  | 1.5 ± 0.1 | 0.0 ± 0.0  | 97 ± 3 / 1 ± 1 / 2 ± 2                 |
| small   | s10x5-stall200  | 18.0 ± 1.8        | 36.7 ± 5.6 | 0.1 ± 0.1  | 0.3 ± 0.1  | 2.5 ± 0.2  | 2.9 ± 0.5  | 3.0 ± 0.1  | 0.8 ± 0.3 | 53.7 ± 6.5 | 99 ± 1 / 0 ± 0 / 1 ± 1                 |
| small   | s25x25          | 29.1 ± 12.2       | 84.4 ± 0.8 | 0.3 ± 0.0  | 0.5 ± 0.1  | 2.7 ± 0.6  | 5.3 ± 0.4  | 5.7 ± 0.7  | 1.1 ± 0.1 | 0.0 ± 0.0  | 100 ± 0 / 0 ± 0 / 0 ± 0                |
| small   | startup         | 33.0 ± 1.1        | 29.2 ± 2.5 | 13.5 ± 1.4 | 11.9 ± 1.0 | 2.8 ± 1.0  | 4.0 ± 0.9  | 38.3 ± 6.5 | 0.3 ± 0.1 | 0.0 ± 0.0  | 59 ± 3 / 17 ± 2 / 24 ± 2               |
| small   | terminal-create | 13.9 ± 2.8        | 81.7 ± 3.7 | 0.5 ± 0.5  | 3.5 ± 0.5  | 7.4 ± 4.3  | 4.8 ± 1.5  | 1.8 ± 1.1  | 0.4 ± 0.3 | 0.0 ± 0.0  | 96 ± 6 / 0 ± 0 / 4 ± 6                 |
| p300    | idle-profiled   | 0.3 ± 0.1         | 13.9 ± 0.6 | 2.6 ± 1.1  | 2.2 ± 0.6  | 2.3 ± 0.9  | 70.4 ± 1.1 | 7.3 ± 1.1  | 1.2 ± 0.4 | 0.0 ± 0.0  | 0 / 0 / 100                            |
| p300    | s10x5           | 9.8 ± 1.5         | 81.3 ± 1.0 | 0.2 ± 0.1  | 0.6 ± 0.1  | 3.0 ± 1.6  | 5.9 ± 0.4  | 7.4 ± 0.3  | 1.6 ± 0.2 | 0.0 ± 0.0  | 100 ± 0 / 0 ± 0 / 0 ± 0                |
| p300    | s10x5-browser   | 9.1 ± 1.3         | 82.2 ± 1.0 | 0.6 ± 0.1  | 0.6 ± 0.0  | 2.7 ± 1.0  | 5.8 ± 0.4  | 6.6 ± 1.0  | 1.5 ± 0.1 | 0.0 ± 0.0  | 99 ± 1 / 1 ± 1 / 0 ± 0                 |
| p300    | startup         | 46.8 ± 4.4        | 35.0 ± 1.0 | 10.7 ± 0.3 | 10.7 ± 0.6 | 2.9 ± 0.6  | 4.7 ± 0.5  | 35.3 ± 0.6 | 0.7 ± 0.3 | 0.0 ± 0.0  | 68 ± 1 / 12 ± 1 / 20 ± 1               |
| p1900   | idle-profiled   | 0.4 ± 0.1         | 19.3 ± 1.7 | 0.9 ± 0.7  | 1.9 ± 0.8  | 6.7 ± 3.1  | 65.7 ± 5.2 | 4.3 ± 0.7  | 1.2 ± 0.7 | 0.0 ± 0.0  | 75 ± 25 / 0 ± 0 / 25 ± 25              |
| p1900   | s10x5           | 9.0 ± 1.0         | 81.7 ± 0.5 | 0.2 ± 0.1  | 0.6 ± 0.0  | 3.4 ± 0.5  | 6.1 ± 0.4  | 6.4 ± 0.2  | 1.5 ± 0.1 | 0.0 ± 0.0  | 99 ± 1 / 0 ± 0 / 1 ± 1                 |
| p1900   | s10x5-browser   | 10.0 ± 1.4        | 81.7 ± 0.5 | 0.6 ± 0.5  | 0.7 ± 0.1  | 2.6 ± 0.9  | 6.4 ± 0.2  | 6.5 ± 0.3  | 1.5 ± 0.0 | 0.0 ± 0.0  | 99 ± 1 / 0 ± 1 / 1 ± 1                 |
| p1900   | startup         | 46.6 ± 0.8        | 44.0 ± 2.0 | 10.0 ± 1.8 | 9.1 ± 1.2  | 3.2 ± 0.3  | 6.9 ± 0.7  | 26.1 ± 2.8 | 0.6 ± 0.1 | 0.0 ± 0.0  | 79 ± 3 / 7 ± 1 / 14 ± 2                |

## Whole main thread (macOS `sample`, probes off): node+JS vs Chromium/Electron native, % of non-idle samples

| profile | window               | runs | non-idle % of wall | node+JS %  | Chromium-native % | main thread CPU % (ps) |
| ------- | -------------------- | ---- | ------------------ | ---------- | ----------------- | ---------------------- |
| small   | idle-native          | 3    | 4.0 ± 0.5          | 16.9 ± 2.4 | 83.1 ± 2.4        | 1.6 ± 0.1              |
| small   | s10x5-native         | 2    | 11.4 ± 0.5         | 71.6 ± 4.4 | 28.4 ± 4.4        | 10.8 ± 0.9             |
| p300    | idle-native          | 1    | 3.5                | 12.3       | 87.7              | 1.7                    |
| p300    | s10x5-browser-native | 2    | 10.7 ± 0.8         | 71.9 ± 0.3 | 28.1 ± 0.3        | 10.8 ± 0.8             |
| p1900   | idle-native          | 3    | 5.4 ± 1.2          | 12.5 ± 2.3 | 87.5 ± 2.3        | 2.0 ± 0.3              |
| p1900   | s10x5-browser-native | 1    | 11.1               | 72.7       | 27.3              | 11.3                   |

## Focused echoes over 50 ms: what main ran between the key and its echo

| profile | window          | keys | misses | dominant class (count)                              | miss ms by class (sum over runs)                                                                                         |
| ------- | --------------- | ---- | ------ | --------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| small   | idle-profiled   | 0    | 0      | -                                                   | -                                                                                                                        |
| small   | restore-burst   | 1194 | 42     | runtime-background 22, main-idle 19, unowned 1      | idle 1993, runtime-background 1852, gc 128, unowned 123, native 76, runtime-own 22, shell 15, host 8, rig 5              |
| small   | s10x5           | 1639 | 2      | main-idle 2                                         | idle 239, runtime-background 15, runtime-own 1, gc 1, unowned 0                                                          |
| small   | s10x5-browser   | 1668 | 2      | main-idle 2                                         | idle 126                                                                                                                 |
| small   | s10x5-stall200  | 1535 | 84     | injected 83, main-idle 1                            | injected 11711, idle 823, runtime-background 689, gc 168, native 74, rig 71, unowned 52, runtime-own 23, host 4, shell 1 |
| small   | s25x25          | 1589 | 40     | main-idle 31, runtime-background 6, gc 2, unowned 1 | idle 3619, runtime-background 1122, gc 132, unowned 101, native 76, runtime-own 32, rig 17, host 8, shell 5              |
| small   | startup         | 0    | 0      | -                                                   | -                                                                                                                        |
| small   | terminal-create | 0    | 0      | -                                                   | -                                                                                                                        |
| p300    | idle-profiled   | 0    | 0      | -                                                   | -                                                                                                                        |
| p300    | s10x5           | 1661 | 4      | main-idle 4                                         | idle 861, runtime-background 45, native 2, runtime-own 1, gc 1, unowned 1                                                |
| p300    | s10x5-browser   | 1631 | 7      | main-idle 7                                         | idle 1513, runtime-background 90, gc 3, unowned 2, runtime-own 2, native 2                                               |
| p300    | startup         | 0    | 0      | -                                                   | -                                                                                                                        |
| p1900   | idle-profiled   | 0    | 0      | -                                                   | -                                                                                                                        |
| p1900   | s10x5           | 1642 | 5      | main-idle 5                                         | idle 424, runtime-background 50, gc 2, native 2, unowned 1, runtime-own 1, host 1, rig 1                                 |
| p1900   | s10x5-browser   | 1634 | 1      | main-idle 1                                         | idle 52                                                                                                                  |
| p1900   | startup         | 0    | 0      | -                                                   | -                                                                                                                        |

K0 (all windows except the injected stall): 103 misses; 71 had main asleep for most of the miss (main-idle: no main work explains them); of the other 32, 0 dominated by shell work; shell is 0.5% of the busy main time inside miss windows.

## Main-side keystroke path (ms, mean of per-run p50 / p99)

| profile | window         | key leaves renderer → main dispatch | main dispatch → daemon write | main dispatch → echo forwarded | echo forwarded → renderer |
| ------- | -------------- | ----------------------------------- | ---------------------------- | ------------------------------ | ------------------------- |
| small   | restore-burst  | 0.2 ± 0.1 / 26.3 ± 19.7             | 0.0 ± 0.0 / 0.1 ± 0.0        | 0.5 ± 0.2 / 71.5 ± 85.3        | 0.2 ± 0.1 / 1.4 ± 0.9     |
| small   | s10x5          | 0.1 ± 0.1 / 0.6 ± 0.1               | 0.0 ± 0.0 / 0.1 ± 0.1        | 0.2 ± 0.1 / 5.3 ± 6.0          | 0.1 ± 0.1 / 0.3 ± 0.1     |
| small   | s10x5-browser  | 0.2 ± 0.1 / 0.7 ± 0.3               | 0.0 ± 0.0 / 0.1 ± 0.0        | 0.2 ± 0.1 / 5.7 ± 2.1          | 0.1 ± 0.1 / 0.3 ± 0.1     |
| small   | s10x5-stall200 | 0.2 ± 0.1 / 177.1 ± 13.1            | 0.0 ± 0.0 / 0.1 ± 0.0        | 0.2 ± 0.1 / 10.6 ± 3.2         | 0.1 ± 0.1 / 0.3 ± 0.1     |
| small   | s25x25         | 0.2 ± 0.1 / 3.7 ± 4.5               | 0.0 ± 0.0 / 0.1 ± 0.1        | 0.7 ± 0.7 / 68.1 ± 95.1        | 0.2 ± 0.1 / 0.3 ± 0.1     |
| p300    | s10x5          | 0.1 ± 0.1 / 0.6 ± 0.3               | 0.0 ± 0.0 / 0.1 ± 0.1        | 0.3 ± 0.1 / 9.6 ± 7.4          | 0.1 ± 0.1 / 0.4 ± 0.1     |
| p300    | s10x5-browser  | 0.1 ± 0.1 / 0.6 ± 0.1               | 0.0 ± 0.0 / 0.1 ± 0.0        | 0.3 ± 0.1 / 7.6 ± 8.3          | 0.2 ± 0.1 / 0.3 ± 0.2     |
| p1900   | s10x5          | 0.2 ± 0.1 / 0.6 ± 0.2               | 0.0 ± 0.0 / 0.1 ± 0.1        | 0.3 ± 0.1 / 13.8 ± 6.4         | 0.1 ± 0.1 / 0.2 ± 0.1     |
| p1900   | s10x5-browser  | 0.2 ± 0.1 / 0.8 ± 0.2               | 0.0 ± 0.0 / 0.1 ± 0.1        | 0.3 ± 0.1 / 5.1 ± 1.4          | 0.1 ± 0.1 / 0.3 ± 0.1     |

## Idle (5 min, no input): CPU % and RSS MB by process role (mean ± sd)

| profile | main CPU % | renderer CPU % | helpers CPU % | daemon tree CPU % | main RSS MB | renderer RSS MB | helpers RSS MB | daemon tree RSS MB | main RSS peak MB |
| ------- | ---------- | -------------- | ------------- | ----------------- | ----------- | --------------- | -------------- | ------------------ | ---------------- |
| small   | 1.2 ± 0.1  | 1.2 ± 0.1      | 0.3 ± 0.1     | 0.3 ± 0.0         | 363 ± 87    | 462 ± 66        | 188 ± 10       | 118 ± 6            | 633 ± 16         |
| p300    | 1.5 ± 0.3  | 1.3 ± 0.2      | 0.3 ± 0.0     | 0.3 ± 0.0         | 333 ± 57    | 475 ± 66        | 179 ± 7        | 112 ± 4            | 501 ± 115        |
| p1900   | 1.7 ± 0.1  | 1.2 ± 0.2      | 0.3 ± 0.0     | 0.3 ± 0.0         | 411 ± 79    | 544 ± 113       | 190 ± 13       | 119 ± 9            | 514 ± 12         |

## Startup milestones (ms since main start; mean ± sd)

| profile | phase   | session-ready ms (rig clock) | store-loaded | did-finish-load | first-window-startup-services-ready | local-pty-startup-ready | renderer-session-get-done | renderer-startup-hydration-done |
| ------- | ------- | ---------------------------- | ------------ | --------------- | ----------------------------------- | ----------------------- | ------------------------- | ------------------------------- |
| small   | cold    | 3343 ± 47                    | 688 ± 70     | 1085 ± 52       | 1265 ± 21                           | 1265 ± 21               | 1348 ± 56                 | 1557 ± 34                       |
| small   | restore | 4117 ± 631                   | 988 ± 282    | 1452 ± 368      | 1389 ± 359                          | 1390 ± 359              | 1871 ± 567                | 2720 ± 832                      |
| p300    | cold    | 5272 ± 1523                  | 1372 ± 522   | 2119 ± 758      | 2498 ± 890                          | 2498 ± 890              | 2655 ± 918                | 3863 ± 1445                     |
| p1900   | cold    | 5431 ± 2276                  | 1059 ± 310   | 1659 ± 583      | 1984 ± 898                          | 1984 ± 898              | 2086 ± 836                | 5097 ± 2164                     |

## Longest entry-point spans (all runs)

- small / restore-burst: sock:Pipe:fd114 40ms; sock:Pipe:fd91 20ms
- small / s25x25: sock:Pipe:fd122 38ms
- p300 / s10x5: sock:Pipe:fd113 34ms
- p1900 / startup: invoke:runtime:syncWindowGraph 24ms; invoke:runtime:syncWindowGraph 37ms; invoke:worktrees:listDetected 19ms; invoke:session:patch-entries 19ms; invoke:runtime:syncWindowGraph 26ms

## Top main busy sources (sum of runs, ms)

- small / idle-profiled: native - 268; gc - 44; runtime src/main/opencode 11; unowned node:internal/timers 8; shell src/main/diagnostics 7; runtime src/main/ipc 7; host src/main/git 5; rig rig-probe 5; runtime src/main/ports 4; unowned setupFipsIndicatorChannel 3
- small / restore-burst: runtime node_modules/@xterm/headless 13410; runtime src/main/runtime 10632; runtime src/main/daemon 4172; runtime node_modules/@xterm/addon-serialize 1644; runtime src/main/native-chat 1555; gc - 1346; native - 1330; runtime src/main/ipc 847; runtime src/main/claude 565; runtime src/main/utility-worker-host 376
- small / s10x5: runtime src/main/runtime 5761; runtime node_modules/@xterm/headless 1651; runtime src/main/daemon 1520; runtime src/main/native-chat 1250; native - 916; gc - 576; runtime src/main/claude 496; runtime src/main/utility-worker-host 473; runtime src/main/ipc 464; runtime src/main/agent-hooks 278
- small / s10x5-browser: runtime src/main/runtime 6271; runtime node_modules/@xterm/headless 1822; runtime src/main/daemon 1659; runtime src/main/native-chat 1306; native - 1015; runtime src/main/claude 566; gc - 534; runtime src/main/ipc 501; runtime src/main/utility-worker-host 499; runtime src/main/agent-hooks 297
- small / s10x5-stall200: injected rig 17328; runtime src/main/runtime 5437; runtime node_modules/@xterm/headless 1670; runtime src/main/daemon 1441; runtime src/main/native-chat 1212; native - 959; gc - 801; runtime src/main/claude 493; runtime src/main/utility-worker-host 456; runtime src/main/ipc 447
- small / s25x25: runtime src/main/runtime 18674; runtime src/main/native-chat 6744; runtime node_modules/@xterm/headless 5018; runtime src/main/daemon 3612; runtime src/main/utility-worker-host 2954; native - 2743; runtime src/main/claude 2156; gc - 1476; runtime src/main/agent-hooks 1386; runtime src/main/ipc 1310
- small / startup: unowned node:internal/modules/cjs/loader 484; unowned readFileUtf8 352; shell src/main/window 189; runtime src/main/persistence 169; runtime src/main/runtime 157; native - 123; runtime src/main/codex 96; gc - 86; unowned file:///Users/jinwoo/orca/workspaces/orca/offmain-step0-meas 81; runtime src/main/skills 77
- small / terminal-create: runtime src/main/codex 499; runtime src/main/runtime 155; gc - 78; runtime src/main/persistence 63; runtime src/main/daemon 61; native - 53; runtime src/main/ipc 31; runtime src/main/pi 27; runtime src/main/opencode 25; runtime src/main/pty 24
- p300 / idle-profiled: native - 373; runtime src/main/ipc 25; runtime src/main/ports 16; gc - 13; unowned setupFipsIndicatorChannel 13; runtime src/main/opencode 11; shell src/main/diagnostics 9; rig rig-probe 7; runtime src/main/native-chat 6; host src/main/git 6
- p300 / s10x5: runtime src/main/runtime 6854; runtime src/main/daemon 1742; runtime node_modules/@xterm/headless 1688; runtime src/main/native-chat 1313; native - 1055; runtime src/main/claude 633; runtime src/main/ipc 599; runtime src/main/utility-worker-host 509; gc - 504; runtime src/main/agent-hooks 289
- p300 / s10x5-browser: runtime src/main/runtime 6288; runtime src/main/daemon 1674; runtime node_modules/@xterm/headless 1588; runtime src/main/native-chat 1322; native - 957; runtime src/main/claude 561; runtime src/main/ipc 525; runtime src/main/utility-worker-host 486; gc - 447; runtime src/main/agent-hooks 281
- p300 / startup: unowned readFileUtf8 801; unowned node:internal/modules/cjs/loader 768; runtime src/main/runtime 657; runtime src/main/persistence 346; shell src/main/window 334; native - 326; runtime src/main/ipc 215; gc - 211; runtime src/main/codex 197; unowned file:///Users/jinwoo/orca/workspaces/orca/offmain-step0-meas 147
- p1900 / idle-profiled: native - 493; runtime src/main/ipc 56; gc - 51; runtime src/main/ports 48; runtime src/main/opencode 12; rig rig-probe 10; unowned setupFipsIndicatorChannel 9; runtime src/main/native-chat 8; runtime src/main/runtime 8; host src/main/git 6
- p1900 / s10x5: runtime src/main/runtime 6033; runtime node_modules/@xterm/headless 1668; runtime src/main/daemon 1600; runtime src/main/native-chat 1235; native - 986; runtime src/main/ipc 600; gc - 548; runtime src/main/claude 525; runtime src/main/utility-worker-host 496; runtime src/main/agent-hooks 277
- p1900 / s10x5-browser: runtime src/main/runtime 6751; runtime src/main/daemon 1798; runtime node_modules/@xterm/headless 1745; runtime src/main/native-chat 1404; native - 1150; runtime src/main/ipc 681; runtime src/main/claude 570; runtime src/main/utility-worker-host 523; gc - 487; runtime src/main/agent-hooks 303
- p1900 / startup: runtime src/main/runtime 717; unowned node:internal/modules/cjs/loader 592; runtime src/main/persistence 540; unowned readFileUtf8 530; native - 502; runtime src/main/ipc 489; runtime src/main/sqlite 361; shell src/main/window 254; gc - 228; host src/main/ipc 178

Ranges (min–max across runs) of echo p99 per window: small/idle n/a; small/idle-native n/a; small/idle-profiled n/a; small/restore-burst 15.1–169.2; small/s10x5 2.2–17.7; small/s10x5-browser 5.2–12.7; small/s10x5-native 4.6–8.4; small/s10x5-noprobe 3.2–26.0; small/s10x5-stall200 171.5–198.0; small/s10x5-trace 3.6–38.4; small/s25x25 12.1–178.3; small/startup n/a; small/terminal-create n/a; p300/idle n/a; p300/idle-native n/a; p300/idle-profiled n/a; p300/s10x5 2.4–16.6; p300/s10x5-browser 1.6–17.7; p300/s10x5-browser-native 5.5–7.2; p300/startup n/a; p1900/idle n/a; p1900/idle-native n/a; p1900/idle-profiled n/a; p1900/s10x5 8.3–20.9; p1900/s10x5-browser 6.0–7.0; p1900/s10x5-browser-native 6.0–62.8; p1900/startup n/a

## Background load during each window (other processes, % of all cores; free memory)

Heavy = other processes averaged 20% or more of all cores during the window. "missing" = the sampler was not running yet.

| profile | round | window               | others CPU % avg / max | total CPU % avg | free MB min | flag  | echo p99 | main busy split runtime % |
| ------- | ----- | -------------------- | ---------------------- | --------------- | ----------- | ----- | -------- | ------------------------- |
| small   | 0     | idle                 | 18.4 / 47.8            | 18.6            | 194         |       | -        | -                         |
| small   | 1     | idle                 | 8.4 / 25.9             | 8.6             | 59          |       | -        | -                         |
| small   | 2     | idle                 | 15.1 / 50.2            | 15.3            | 65          |       | -        | -                         |
| small   | 0     | idle-native          | 10.9 / 12.7            | 12.5            | 63          |       | -        | -                         |
| small   | 1     | idle-native          | 9.5 / 14.8             | 11.3            | 900         |       | -        | -                         |
| small   | 2     | idle-native          | 8.3 / 15.1             | 10.1            | 5201        |       | -        | -                         |
| small   | 0     | idle-profiled        | 9.9 / 14.8             | 10.3            | 1195        |       | -        | 0.7                       |
| small   | 1     | idle-profiled        | 8.0 / 10.4             | 8.5             | 88          |       | -        | 1.2                       |
| small   | 2     | idle-profiled        | 9.5 / 17.8             | 9.9             | 5161        |       | -        | 0.7                       |
| small   | 0     | restore-burst        | 28.8 / 42.8            | 34.6            | 142         | HEAVY | 54.2     | 84.3                      |
| small   | 1     | restore-burst        | 13.9 / 38.8            | 18.3            | 69          |       | 15.1     | 76.0                      |
| small   | 2     | restore-burst        | 33.6 / 51.7            | 40.7            | 76          | HEAVY | 169.2    | 79.7                      |
| small   | 0     | s10x5                | 14.4 / 24.8            | 16.8            | 61          |       | 5        | 63.1                      |
| small   | 1     | s10x5                | 8.4 / 20.6             | 10.7            | 3385        |       | 2.2      | 54.8                      |
| small   | 2     | s10x5                | 24.6 / 47.4            | 27.9            | 1772        | HEAVY | 17.7     | 55.1                      |
| small   | 0     | s10x5-browser        | 20.3 / 32.5            | 23.8            | 508         | HEAVY | 12.7     | 68.7                      |
| small   | 1     | s10x5-browser        | 14.4 / 40.7            | 17.4            | 146         |       | 5.2      | 57.9                      |
| small   | 2     | s10x5-browser        | 13.2 / 23.3            | 16.4            | 686         |       | 6.4      | 48.8                      |
| small   | 0     | s10x5-native         | 17.4 / 25.4            | 21.9            | 59          |       | 8.4      | -                         |
| small   | 1     | s10x5-native         | 12.0 / 19.1            | 16.0            | 1013        |       | 4.6      | -                         |
| small   | 2     | s10x5-native         | 12.9 / 22.9            | 17.5            | 26          |       | 5.4      | -                         |
| small   | 0     | s10x5-noprobe        | 20.4 / 32.3            | 22.8            | 90          | HEAVY | 6.1      | -                         |
| small   | 1     | s10x5-noprobe        | 12.1 / 34.4            | 14.1            | 73          |       | 3.2      | -                         |
| small   | 2     | s10x5-noprobe        | 30.4 / 52.6            | 34.1            | 2219        | HEAVY | 26       | -                         |
| small   | 0     | s10x5-stall200       | 24.6 / 37.8            | 28.0            | 73          | HEAVY | 188.5    | -                         |
| small   | 1     | s10x5-stall200       | 9.1 / 15.8             | 11.8            | 5855        |       | 198      | -                         |
| small   | 2     | s10x5-stall200       | 11.6 / 24.9            | 14.5            | 1307        |       | 171.5    | -                         |
| small   | 0     | s10x5-trace          | 38.8 / 65.7            | 42.5            | 152         | HEAVY | 38.4     | -                         |
| small   | 1     | s10x5-trace          | 12.2 / 33.2            | 14.8            | 34          |       | 6.3      | -                         |
| small   | 2     | s10x5-trace          | 16.6 / 36.2            | 19.1            | 81          |       | 3.6      | -                         |
| small   | 0     | s25x25               | 43.7 / 71.6            | 53.8            | 101         | HEAVY | 178.3    | 82.9                      |
| small   | 1     | s25x25               | 7.1 / 11.2             | 12.6            | 2340        |       | 12.1     | 71.9                      |
| small   | 2     | s25x25               | 28.1 / 46.4            | 36.5            | 33          | HEAVY | 14.9     | 72.2                      |
| small   | 0     | startup              | 13.5 / 13.5            | 14.0            | 1300        |       | -        | -                         |
| small   | 1     | startup              | 11.0 / 11.0            | 11.0            | 4776        |       | -        | -                         |
| small   | 2     | startup              | 12.6 / 12.6            | 12.6            | 10666       |       | -        | -                         |
| small   | 0     | terminal-create      | missing                | missing         | missing     | -     | -        | -                         |
| small   | 1     | terminal-create      | 9.3 / 9.3              | 11.1            | 5975        |       | -        | -                         |
| small   | 2     | terminal-create      | 42.7 / 42.7            | 45.6            | 2611        | HEAVY | -        | -                         |
| p300    | 0     | idle                 | 28.7 / 76.7            | 28.9            | 64          | HEAVY | -        | -                         |
| p300    | 1     | idle                 | 18.1 / 56.9            | 18.3            | 61          |       | -        | -                         |
| p300    | 2     | idle                 | 18.6 / 58.7            | 18.8            | 64          |       | -        | -                         |
| p300    | 0     | idle-native          | 51.8 / 70.3            | 53.9            | 121         | HEAVY | -        | -                         |
| p300    | 1     | idle-native          | 12.5 / 24.1            | 14.2            | 5374        |       | -        | -                         |
| p300    | 2     | idle-native          | 20.7 / 34.8            | 22.3            | 107         | HEAVY | -        | -                         |
| p300    | 0     | idle-profiled        | 44.2 / 70.1            | 44.9            | 93          | HEAVY | -        | 8.8                       |
| p300    | 1     | idle-profiled        | 19.1 / 31.5            | 19.6            | 1896        |       | -        | 7.9                       |
| p300    | 2     | idle-profiled        | 11.3 / 15.9            | 11.7            | 3317        |       | -        | 0.8                       |
| p300    | 0     | s10x5                | 25.9 / 41.9            | 29.0            | 3232        | HEAVY | 11.4     | 65.9                      |
| p300    | 1     | s10x5                | 28.5 / 54.6            | 31.5            | 30          | HEAVY | 16.6     | 66.6                      |
| p300    | 2     | s10x5                | 21.0 / 27.0            | 23.5            | 141         | HEAVY | 2.4      | 86.2                      |
| p300    | 0     | s10x5-browser        | 15.2 / 21.7            | 17.7            | 1298        |       | 4.8      | 61.4                      |
| p300    | 1     | s10x5-browser        | 11.5 / 16.3            | 13.9            | 2598        |       | 1.6      | 64.2                      |
| p300    | 2     | s10x5-browser        | 33.9 / 56.6            | 37.1            | 86          | HEAVY | 17.7     | 87.0                      |
| p300    | 0     | s10x5-browser-native | 16.5 / 21.3            | 20.7            | 686         |       | 5.5      | -                         |
| p300    | 1     | s10x5-browser-native | 12.3 / 18.5            | 16.6            | 100         |       | 5.9      | -                         |
| p300    | 2     | s10x5-browser-native | 20.9 / 38.8            | 25.2            | 69          | HEAVY | 7.2      | -                         |
| p300    | 0     | startup              | 42.5 / 55.8            | 46.8            | 113         | HEAVY | -        | -                         |
| p300    | 1     | startup              | missing                | missing         | missing     | -     | -        | -                         |
| p300    | 2     | startup              | 49.2 / 49.2            | 49.8            | 481         | HEAVY | -        | -                         |
| p1900   | 0     | idle                 | 12.7 / 42.4            | 12.9            | 80          |       | -        | -                         |
| p1900   | 1     | idle                 | 17.1 / 50.3            | 17.3            | 68          |       | -        | -                         |
| p1900   | 2     | idle                 | 8.5 / 29.0             | 8.7             | 1208        |       | -        | -                         |
| p1900   | 0     | idle-native          | 9.8 / 12.7             | 11.5            | 69          |       | -        | -                         |
| p1900   | 1     | idle-native          | 19.4 / 43.6            | 21.6            | 330         |       | -        | -                         |
| p1900   | 2     | idle-native          | 12.1 / 21.2            | 13.8            | 1526        |       | -        | -                         |
| p1900   | 0     | idle-profiled        | 14.3 / 35.5            | 14.8            | 1600        |       | -        | 3.0                       |
| p1900   | 1     | idle-profiled        | 18.2 / 21.9            | 18.7            | 1605        |       | -        | 1.3                       |
| p1900   | 2     | idle-profiled        | 15.4 / 33.2            | 15.8            | 2221        |       | -        | 2.4                       |
| p1900   | 0     | s10x5                | 12.1 / 19.6            | 14.6            | 81          |       | 8.3      | 62.7                      |
| p1900   | 1     | s10x5                | 14.8 / 33.1            | 17.5            | 65          |       | 20.9     | 86.0                      |
| p1900   | 2     | s10x5                | 21.3 / 52.3            | 24.5            | 82          | HEAVY | 13.8     | 86.4                      |
| p1900   | 0     | s10x5-browser        | 11.8 / 16.9            | 14.4            | 100         |       | 6        | 62.0                      |
| p1900   | 1     | s10x5-browser        | 23.0 / 51.4            | 26.1            | 89          | HEAVY | 6.2      | 86.3                      |
| p1900   | 2     | s10x5-browser        | 21.9 / 34.6            | 25.2            | 467         | HEAVY | 7        | 85.6                      |
| p1900   | 0     | s10x5-browser-native | 16.1 / 26.0            | 20.4            | 68          |       | 6        | -                         |
| p1900   | 1     | s10x5-browser-native | 26.7 / 42.1            | 32.2            | 109         | HEAVY | 62.8     | -                         |
| p1900   | 2     | s10x5-browser-native | 17.7 / 44.1            | 22.8            | 185         |       | 8.7      | -                         |
| p1900   | 0     | startup              | 20.9 / 20.9            | 20.9            | 6058        | HEAVY | -        | -                         |
| p1900   | 1     | startup              | 22.3 / 22.3            | 22.3            | 9194        | HEAVY | -        | -                         |
| p1900   | 2     | startup              | 9.0 / 9.0              | 9.0             | 7681        |       | -        | -                         |
