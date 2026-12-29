# First stage of #89382: every row of the terminal alone

PR `e7716683701` against main `936d16c9b17`, run 52392974989, judged once by `lab/cells/RULE.md` (`ac9860482d9`). Mean difference over 8 jobs, 95% interval. Minus is faster or smaller. `bun` = compiled Bun, `node` = as shipped, `nodeFast` = Node with the fast path, `page` = the desktop's terminal. Raw output of the judge: the `.txt` files here; servers and window: `server-*.txt`, `window.txt`; rows for the second stage: `todo-*.txt`.

| Row                          | Linux x64                           | Linux arm64                         | Windows x64                           | Mac                                |
| ---------------------------- | ----------------------------------- | ----------------------------------- | ------------------------------------- | ---------------------------------- |
| bun parse seq                | -5.56% [-8.91, -2.22] better        | +2.66% [+0.98, +4.33] WORSE         | -5.64% [-7.21, -4.07] better          | -4.00% [-4.54, -3.46] better       |
| bun snapshot seq             | -7.99% [-8.39, -7.59] better        | -6.77% [-7.63, -5.91] better        | -9.95% [-12.05, -7.85] better         | -7.47% [-8.21, -6.73] better       |
| bun restore seq              | -19.47% [-22.10, -16.84] better     | -13.82% [-14.29, -13.34] better     | -21.40% [-24.60, -18.19] better       | -14.96% [-15.87, -14.04] better    |
| bun parse logs               | +0.12% [-2.00, +2.24] passed        | +0.49% [+0.01, +0.97] passed        | -1.86% [-3.26, -0.47] better          | -1.11% [-1.88, -0.34] better       |
| bun snapshot logs            | +0.71% [-0.95, +2.37] NOT SHOWN     | +2.54% [+2.07, +3.01] WORSE         | -0.48% [-2.51, +1.56] passed          | +0.34% [-0.46, +1.15] passed       |
| bun restore logs             | -7.80% [-8.61, -6.99] better        | -5.57% [-6.28, -4.85] better        | -9.53% [-10.89, -8.18] better         | -6.81% [-8.12, -5.51] better       |
| bun parse marks              | +3.09% [+1.41, +4.77] WORSE         | +2.45% [+1.36, +3.54] WORSE         | +2.66% [+0.98, +4.33] WORSE           | -0.46% [-1.85, +0.94] NO ANSWER    |
| bun snapshot marks           | +1.63% [-2.49, +5.76] NOT SHOWN     | +2.86% [+2.53, +3.20] WORSE         | +4.76% [+3.52, +5.99] WORSE           | +2.46% [+1.58, +3.34] WORSE        |
| bun restore marks            | -0.85% [-1.95, +0.26] passed        | -0.65% [-1.36, +0.05] passed        | -1.85% [-3.49, -0.21] better          | +2.99% [+1.92, +4.05] WORSE        |
| bun parse wide               | +3.62% [+0.81, +6.42] WORSE         | +0.77% [+0.25, +1.29] WORSE         | -1.33% [-2.83, +0.16] passed          | +0.04% [-0.55, +0.63] passed       |
| bun snapshot wide            | -1.09% [-2.44, +0.26] passed        | -0.05% [-0.43, +0.32] passed        | +0.35% [-0.88, +1.59] passed          | -0.52% [-1.63, +0.58] passed       |
| bun restore wide             | -0.00% [-2.16, +2.15] passed        | -5.47% [-6.97, -3.96] better        | -5.21% [-6.33, -4.09] better          | -4.82% [-6.16, -3.49] better       |
| bun parse tui                | -2.66% [-3.90, -1.42] better        | -4.11% [-5.05, -3.16] better        | -4.61% [-6.34, -2.87] better          | -1.89% [-2.93, -0.84] better       |
| bun snapshot tui             | -1.82% [-4.48, +0.84] passed        | -0.38% [-0.65, -0.11] passed        | -0.68% [-2.36, +0.99] passed          | -1.13% [-2.55, +0.28] passed       |
| bun restore tui              | -37.13% [-39.84, -34.43] better     | -44.57% [-46.62, -42.53] better     | -42.03% [-42.81, -41.25] better       | -37.94% [-38.87, -37.02] better    |
| bun parse linkrow            | -0.29% [-1.92, +1.33] passed        | +2.17% [+1.50, +2.83] WORSE         | -0.06% [-2.55, +2.42] passed          | -1.75% [-2.71, -0.79] better       |
| bun snapshot linkrow         | +0.16% [-0.41, +0.73] passed        | +0.26% [-0.22, +0.75] passed        | -0.09% [-3.33, +3.14] NOT SHOWN       | -0.62% [-1.17, -0.07] passed       |
| bun restore linkrow          | +0.24% [-1.57, +2.05] passed        | +1.72% [+1.27, +2.18] WORSE         | -2.51% [-7.79, +2.77] passed          | +3.42% [+2.95, +3.88] WORSE        |
| bun resize logs              | +1.79% [-0.16, +3.74] NOT SHOWN     | +0.28% [-1.42, +1.97] passed        | -1.42% [-4.60, +1.76] passed          | +1.53% [-0.72, +3.78] NOT SHOWN    |
| bun open                     | -91.75% [-97.69, -85.80] NO ANSWER  | -98.35% [-104.38, -92.32] better    | -90.68% [-96.77, -84.58] NO ANSWER    | -89.91% [-91.10, -88.72] NO ANSWER |
| bun memory idle heap         | -43.04% [-43.05, -43.04] better     | -42.24% [-42.24, -42.24] better     | -43.05% [-43.05, -43.04] better       | -43.05% [-43.05, -43.05] better    |
| bun memory seq heap          | -17.60% [-17.60, -17.60] better     | -17.62% [-17.62, -17.62] better     | -17.60% [-17.60, -17.60] better       | -17.60% [-17.61, -17.58] better    |
| bun memory logs heap         | -13.47% [-13.48, -13.47] better     | -13.49% [-13.49, -13.49] better     | -13.42% [-13.55, -13.29] better       | -13.47% [-13.47, -13.47] better    |
| bun memory marks heap        | +6.32% [+6.32, +6.32] WORSE         | +6.30% [+6.30, +6.30] WORSE         | +6.32% [+6.32, +6.32] WORSE           | +6.32% [+6.32, +6.32] WORSE        |
| bun memory read heap         | -13.51% [-13.54, -13.49] better     | -13.49% [-13.49, -13.49] better     | -13.49% [-13.51, -13.47] better       | -13.48% [-13.48, -13.48] better    |
| bun memory linkrow heap      | -0.27% [-0.27, -0.27] passed        | -0.26% [-0.26, -0.26] passed        | -0.27% [-0.27, -0.27] passed          | -0.27% [-0.27, -0.27] passed       |
| bun memory accents heap      | +1.69% [+1.69, +1.69] WORSE         | +1.66% [+1.66, +1.66] WORSE         | +1.69% [+1.69, +1.69] WORSE           | +1.69% [+1.69, +1.69] WORSE        |
| node parse seq               | -2.56% [-3.16, -1.97] better        | -1.68% [-1.94, -1.41] better        | -1.33% [-1.90, -0.77] better          | -0.95% [-1.32, -0.59] better       |
| node snapshot seq            | -4.80% [-17.65, +8.05] NO ANSWER    | +0.64% [-0.90, +2.19] passed        | -15.13% [-34.87, +4.61] NO ANSWER     | -22.06% [-30.58, -13.55] NO ANSWER |
| node restore seq             | -6.63% [-8.65, -4.60] better        | -5.27% [-5.61, -4.93] better        | -4.52% [-5.17, -3.88] better          | -5.33% [-5.92, -4.74] better       |
| node parse logs              | -1.94% [-2.42, -1.46] better        | -3.93% [-4.56, -3.31] better        | -1.21% [-1.64, -0.79] better          | -0.40% [-1.24, +0.45] passed       |
| node snapshot logs           | -1.82% [-3.12, -0.51] better        | -0.78% [-1.56, -0.00] better        | +0.47% [-0.80, +1.74] passed          | -1.52% [-2.42, -0.62] NO ANSWER    |
| node restore logs            | -1.05% [-2.04, -0.06] better        | -4.64% [-5.00, -4.28] better        | -2.83% [-3.30, -2.35] better          | -4.62% [-5.57, -3.66] better       |
| node parse marks             | +1.94% [-2.09, +5.98] NOT SHOWN     | -7.35% [-10.36, -4.35] better       | +9.77% [+5.98, +13.56] WORSE          | +9.78% [+7.94, +11.62] WORSE       |
| node snapshot marks          | +13.77% [+10.27, +17.27] WORSE      | +7.85% [+5.94, +9.76] WORSE         | +16.92% [+13.03, +20.81] WORSE        | +10.16% [+9.02, +11.30] WORSE      |
| node restore marks           | +1.38% [+0.36, +2.39] WORSE         | +1.93% [+1.01, +2.85] WORSE         | -0.33% [-0.94, +0.27] passed          | -0.22% [-0.84, +0.40] passed       |
| node parse wide              | -26.99% [-43.71, -10.28] NO ANSWER  | -7.65% [-12.99, -2.31] better       | -53.09% [-77.52, -28.66] NO ANSWER    | -19.83% [-33.86, -5.81] NO ANSWER  |
| node snapshot wide           | -19.22% [-36.30, -2.13] NO ANSWER   | -2.53% [-8.65, +3.59] NO ANSWER     | -4.12% [-29.46, +21.22] NO ANSWER     | +16.02% [+2.35, +29.70] NO ANSWER  |
| node restore wide            | +76.58% [+59.72, +93.45] NO ANSWER  | +51.72% [+40.87, +62.56] NO ANSWER  | +66.70% [+46.60, +86.80] NO ANSWER    | +44.53% [+30.13, +58.93] NO ANSWER |
| node parse tui               | +0.20% [-5.53, +5.92] NOT SHOWN     | +2.74% [-7.81, +13.29] NOT SHOWN    | -3.35% [-6.45, -0.24] NO ANSWER       | +15.07% [+7.95, +22.19] NO ANSWER  |
| node snapshot tui            | -0.01% [-1.64, +1.62] passed        | -0.22% [-1.16, +0.72] passed        | +0.50% [-0.73, +1.74] passed          | +0.78% [-1.65, +3.22] NO ANSWER    |
| node restore tui             | -37.48% [-39.40, -35.56] better     | -37.53% [-38.19, -36.86] better     | -39.23% [-39.87, -38.59] better       | -35.93% [-37.03, -34.84] better    |
| node parse linkrow           | +0.12% [-1.94, +2.19] passed        | -3.51% [-5.78, -1.23] better        | +3.67% [+0.29, +7.04] WORSE           | -5.01% [-6.15, -3.87] better       |
| node snapshot linkrow        | +2.39% [-2.87, +7.66] NO ANSWER     | +1.90% [-1.54, +5.34] NO ANSWER     | +3.36% [+2.35, +4.37] WORSE           | -0.54% [-4.94, +3.86] NO ANSWER    |
| node restore linkrow         | -0.84% [-2.29, +0.61] passed        | -3.21% [-3.93, -2.50] better        | -5.30% [-7.47, -3.14] better          | +7.70% [+5.01, +10.40] NO ANSWER   |
| node resize logs             | +1.27% [-0.16, +2.69] NOT SHOWN     | +1.66% [+0.88, +2.44] WORSE         | -0.80% [-1.68, +0.08] passed          | -0.06% [-0.73, +0.62] passed       |
| node open                    | -61.41% [-66.23, -56.58] better     | -62.23% [-64.22, -60.24] better     | -62.21% [-64.93, -59.48] better       | -58.68% [-59.56, -57.79] better    |
| node memory idle heap        | -38.38% [-38.38, -38.38] better     | -38.37% [-38.37, -38.37] better     | -38.38% [-38.39, -38.38] better       | -38.37% [-38.37, -38.37] better    |
| node memory seq heap         | -23.67% [-23.67, -23.66] better     | -23.67% [-23.68, -23.66] better     | -23.67% [-23.68, -23.67] better       | -23.67% [-23.67, -23.67] better    |
| node memory logs heap        | -1.97% [-1.97, -1.97] better        | -1.97% [-1.97, -1.97] better        | -1.97% [-1.97, -1.97] better          | -1.97% [-1.97, -1.97] better       |
| node memory marks heap       | -0.21% [-0.22, -0.21] passed        | -0.21% [-0.21, -0.21] passed        | -0.21% [-0.22, -0.21] passed          | -0.22% [-0.22, -0.21] passed       |
| node memory read heap        | -1.97% [-1.98, -1.97] better        | -1.97% [-1.97, -1.97] better        | -1.97% [-1.97, -1.97] better          | -1.97% [-1.97, -1.96] better       |
| node memory linkrow heap     | -0.76% [-0.76, -0.76] better        | -0.76% [-0.76, -0.76] better        | -0.76% [-0.76, -0.76] better          | -0.76% [-0.76, -0.76] better       |
| node memory accents heap     | -0.76% [-0.76, -0.76] better        | -0.76% [-0.76, -0.76] better        | -0.76% [-0.76, -0.76] better          | -0.76% [-0.76, -0.75] better       |
| nodeFast parse seq           | -0.97% [-1.64, -0.31] better        | -0.51% [-0.81, -0.20] passed        | -1.67% [-2.35, -1.00] better          | -0.21% [-0.84, +0.42] passed       |
| nodeFast snapshot seq        | +1.34% [+0.47, +2.21] WORSE         | +1.94% [+0.88, +3.00] NO ANSWER     | +3.49% [+1.39, +5.60] NO ANSWER       | -1.37% [-2.53, -0.20] better       |
| nodeFast restore seq         | -12.30% [-15.44, -9.16] better      | -9.07% [-9.85, -8.28] better        | -6.45% [-7.21, -5.68] better          | -14.18% [-14.74, -13.61] better    |
| nodeFast parse logs          | -3.51% [-4.40, -2.63] better        | -2.07% [-2.54, -1.60] better        | -1.89% [-2.13, -1.66] better          | -1.37% [-2.28, -0.46] better       |
| nodeFast snapshot logs       | -2.89% [-4.53, -1.25] better        | -2.03% [-2.42, -1.64] better        | +5.73% [-0.10, +11.56] NOT SHOWN      | -0.10% [-1.42, +1.22] passed       |
| nodeFast restore logs        | -1.93% [-2.45, -1.41] better        | -2.53% [-2.97, -2.08] better        | -3.20% [-3.56, -2.83] better          | +0.58% [-0.52, +1.69] passed       |
| nodeFast parse marks         | +6.10% [+2.96, +9.25] WORSE         | -3.40% [-6.37, -0.44] NO ANSWER     | +9.91% [+7.09, +12.74] WORSE          | +1.54% [-0.34, +3.42] NOT SHOWN    |
| nodeFast snapshot marks      | +19.19% [+16.39, +22.00] WORSE      | +12.23% [+11.53, +12.93] WORSE      | +23.22% [+21.95, +24.48] WORSE        | +20.30% [+18.74, +21.86] WORSE     |
| nodeFast restore marks       | -7.71% [-8.62, -6.79] better        | -3.37% [-4.08, -2.66] better        | -1.30% [-2.32, -0.28] better          | -4.53% [-5.51, -3.55] better       |
| nodeFast parse wide          | +19.94% [+17.93, +21.96] WORSE      | +30.47% [+25.39, +35.56] WORSE      | +5.57% [-3.30, +14.44] NOT SHOWN      | +26.41% [+24.04, +28.78] WORSE     |
| nodeFast snapshot wide       | +16.68% [+13.77, +19.59] NO ANSWER  | +27.91% [+19.65, +36.16] NO ANSWER  | +15.07% [+11.83, +18.30] WORSE        | +61.38% [+58.98, +63.78] NO ANSWER |
| nodeFast restore wide        | -98.73% [-107.83, -89.62] NO ANSWER | -98.52% [-105.13, -91.91] NO ANSWER | -134.40% [-153.23, -115.58] NO ANSWER | -117.26% [-121.53, -112.99] better |
| nodeFast parse tui           | -34.32% [-37.74, -30.90] NO ANSWER  | -52.77% [-60.17, -45.37] NO ANSWER  | -10.31% [-27.82, +7.21] NOT SHOWN     | -58.96% [-63.29, -54.63] NO ANSWER |
| nodeFast snapshot tui        | -0.69% [-1.85, +0.47] passed        | -2.33% [-6.27, +1.62] NO ANSWER     | +28.17% [+8.14, +48.21] WORSE         | -10.41% [-15.92, -4.91] NO ANSWER  |
| nodeFast restore tui         | -36.04% [-38.53, -33.56] better     | -35.98% [-37.31, -34.65] better     | +15.99% [-22.03, +54.02] NOT SHOWN    | -24.15% [-26.86, -21.44] NO ANSWER |
| nodeFast parse linkrow       | +6.71% [+4.07, +9.35] WORSE         | -2.89% [-5.21, -0.58] better        | +63.97% [+21.57, +106.37] WORSE       | +2.92% [+1.95, +3.89] WORSE        |
| nodeFast snapshot linkrow    | +2.49% [-2.12, +7.10] NO ANSWER     | +1.40% [-0.65, +3.45] NO ANSWER     | +10.91% [+7.96, +13.86] WORSE         | +8.61% [+4.46, +12.75] WORSE       |
| nodeFast restore linkrow     | -4.21% [-5.42, -3.00] better        | -13.99% [-14.91, -13.07] better     | -2.64% [-3.31, -1.97] better          | -19.62% [-20.59, -18.65] better    |
| nodeFast resize logs         | +0.98% [-0.56, +2.52] NOT SHOWN     | -1.33% [-1.79, -0.88] better        | +1.41% [-0.29, +3.11] NOT SHOWN       | +1.79% [+0.21, +3.37] WORSE        |
| nodeFast open                | -62.98% [-67.03, -58.94] better     | -64.18% [-66.56, -61.79] better     | -70.10% [-72.76, -67.45] better       | -55.42% [-56.59, -54.25] better    |
| nodeFast memory idle heap    | -38.38% [-38.38, -38.38] better     | -38.37% [-38.37, -38.37] better     | -38.38% [-38.38, -38.38] better       | -38.37% [-38.37, -38.37] better    |
| nodeFast memory seq heap     | -28.09% [-28.09, -28.08] better     | -28.09% [-28.10, -28.09] better     | -28.09% [-28.09, -28.09] better       | -28.09% [-28.09, -28.08] better    |
| nodeFast memory logs heap    | -24.83% [-24.83, -24.82] better     | -24.83% [-24.83, -24.82] better     | -24.83% [-24.84, -24.83] better       | -24.83% [-24.84, -24.83] better    |
| nodeFast memory marks heap   | -0.22% [-0.22, -0.22] passed        | -0.22% [-0.22, -0.22] passed        | -0.22% [-0.22, -0.22] passed          | -0.22% [-0.22, -0.22] passed       |
| nodeFast memory read heap    | -24.80% [-24.81, -24.78] better     | -24.81% [-24.82, -24.80] better     | -24.81% [-24.82, -24.80] better       | -24.79% [-24.80, -24.78] better    |
| nodeFast memory linkrow heap | -0.78% [-0.78, -0.78] better        | -0.78% [-0.78, -0.78] better        | -0.78% [-0.78, -0.77] better          | -0.78% [-0.78, -0.78] better       |
| nodeFast memory accents heap | -0.78% [-0.78, -0.78] better        | -0.78% [-0.78, -0.78] better        | -0.78% [-0.78, -0.78] better          | -0.78% [-0.78, -0.78] better       |
| page parse seq               | -0.75% [-1.48, -0.01] better        | -0.12% [-0.44, +0.20] passed        | -1.90% [-2.30, -1.51] better          | +1.43% [+0.69, +2.16] WORSE        |
| page read seq                | +1.64% [+0.64, +2.64] WORSE         | -2.62% [-3.80, -1.44] better        | +1.83% [+1.27, +2.39] WORSE           | +8.98% [+7.27, +10.69] WORSE       |
| page parse logs              | -3.53% [-3.94, -3.12] better        | -3.68% [-4.63, -2.74] better        | -1.89% [-2.36, -1.41] better          | -2.89% [-4.09, -1.70] better       |
| page read logs               | +12.41% [+11.55, +13.27] WORSE      | -4.46% [-5.27, -3.64] better        | +9.94% [+7.82, +12.06] WORSE          | +1.46% [+0.57, +2.35] WORSE        |
| page parse marks             | +5.04% [+2.70, +7.38] WORSE         | +15.24% [+10.17, +20.31] WORSE      | +1.92% [-1.48, +5.31] NOT SHOWN       | +2.54% [+1.81, +3.26] WORSE        |
| page read marks              | +60.25% [+56.21, +64.30] WORSE      | +62.95% [+55.03, +70.86] WORSE      | +55.51% [+51.51, +59.51] WORSE        | +45.85% [+44.60, +47.10] WORSE     |
| page parse wide              | +0.83% [+0.38, +1.28] WORSE         | +1.26% [+0.80, +1.72] WORSE         | -2.50% [-3.37, -1.63] better          | +2.42% [+1.11, +3.73] WORSE        |
| page read wide               | +41.48% [+39.95, +43.00] NO ANSWER  | +28.62% [+25.67, +31.58] WORSE      | +44.30% [+42.40, +46.20] WORSE        | +34.98% [+33.33, +36.64] WORSE     |
| page parse tui               | +0.10% [-0.68, +0.89] passed        | -0.74% [-1.33, -0.15] better        | -0.21% [-0.61, +0.19] passed          | -0.95% [-1.80, -0.09] better       |
| page read tui                | +22.16% [+19.86, +24.46] WORSE      | +2.81% [+1.76, +3.87] WORSE         | +19.66% [+15.82, +23.51] WORSE        | +6.93% [+5.73, +8.12] WORSE        |
| page parse linkrow           | +2.60% [+0.69, +4.52] WORSE         | +11.14% [+7.39, +14.88] WORSE       | +4.02% [-2.95, +11.00] NOT SHOWN      | +6.33% [+5.34, +7.31] WORSE        |
| page read linkrow            | +33.17% [+26.25, +40.09] WORSE      | +15.63% [+13.10, +18.16] WORSE      | +31.11% [+21.89, +40.33] WORSE        | +16.89% [+15.54, +18.24] WORSE     |
| page resize logs             | -6.78% [-9.55, -4.02] NO ANSWER     | -5.45% [-7.22, -3.68] better        | -3.10% [-4.04, -2.16] better          | -7.06% [-8.58, -5.53] better       |
| page open                    | -12.30% [-13.55, -11.06] better     | -12.55% [-13.51, -11.59] better     | -14.13% [-14.84, -13.42] better       | -18.23% [-19.24, -17.22] better    |
| page memory idle heap        | -2.72% [-2.72, -2.72] better        | -2.71% [-2.71, -2.71] better        | -2.72% [-2.72, -2.72] better          | -2.70% [-2.71, -2.69] better       |
| page memory seq heap         | -13.73% [-13.74, -13.73] better     | -13.73% [-13.74, -13.73] better     | -13.73% [-13.74, -13.72] better       | -13.73% [-13.74, -13.72] better    |
| page memory logs heap        | -0.17% [-0.17, -0.17] passed        | -0.17% [-0.17, -0.16] passed        | -0.17% [-0.17, -0.17] passed          | -0.17% [-0.17, -0.16] passed       |
| page memory marks heap       | +0.18% [+0.18, +0.19] passed        | +0.18% [+0.18, +0.19] passed        | +0.18% [+0.18, +0.19] passed          | +0.18% [+0.18, +0.18] passed       |
| page memory read heap        | -0.14% [-0.14, -0.14] passed        | -0.14% [-0.15, -0.14] passed        | -0.14% [-0.15, -0.14] passed          | -0.14% [-0.15, -0.14] passed       |
| page memory linkrow heap     | -0.36% [-0.36, -0.36] passed        | -0.36% [-0.36, -0.36] passed        | -0.36% [-0.36, -0.36] passed          | -0.36% [-0.36, -0.36] passed       |
| page memory accents heap     | -0.13% [-0.13, -0.13] passed        | -0.13% [-0.13, -0.13] passed        | -0.13% [-0.13, -0.13] passed          | -0.13% [-0.13, -0.13] passed       |
