# What the Node server loads at start, by feature

Main at 8a37a5cb406, `orcad-server.js` built like a release (31.6 MB minified). Read-only survey, no product code changed. One idle `orca serve` on Linux x64, no client connected, listed 60 s after start.

- 11,318 of 16,813 modules run at start: 17.7 MB of the file. The other 14.0 MB is loaded by nothing until a feature asks for it, but it sits in the same file.
- "Own" is the code with the feature in its path. "Total" adds what only that feature needs, so it is what leaves the start if the feature is loaded on use. Features overlap (Slack is also in bots), so the rows can't be added up.
- "Load ms" is from an unminified, instrumented build on a busy machine. Use it for the order only.

| Feature                                                             | Own files | Own KB | Total KB | Load ms | KB already loaded only on use |
| ------------------------------------------------------------------- | --------: | -----: | -------: | ------: | ----------------------------: |
| structured chat                                                     |       949 |   1239 |     1806 |    97.2 |                          2011 |
| bots                                                                |       647 |   1097 |     1746 |   110.6 |                           466 |
| orchestration                                                       |       526 |    969 |     1110 |    27.7 |                          1089 |
| codex                                                               |       414 |    652 |      668 |    36.9 |                           567 |
| antigravity                                                         |       241 |    556 |      589 |    18.2 |                           124 |
| claude                                                              |       296 |    487 |      522 |    25.1 |                           407 |
| mobile (phones, relay, e2ee)                                        |       258 |    419 |      485 |    23.6 |                            40 |
| ai-vault (session history)                                          |       289 |    426 |      465 |    36.1 |                            12 |
| zod                                                                 |        95 |    462 |      462 |    20.4 |                             0 |
| rate limits + usage                                                 |       221 |    351 |      425 |    16.8 |                           303 |
| connector-cloud + connectors                                        |       165 |    272 |      409 |    48.5 |                            92 |
| ACP agents                                                          |       131 |    237 |      372 |    22.0 |                           419 |
| WSL                                                                 |       265 |    310 |      364 |    15.6 |                           136 |
| ssh + managed server install                                        |       188 |    341 |      350 |    12.6 |                           419 |
| browser                                                             |       200 |    273 |      340 |    11.4 |                           151 |
| workspace layout                                                    |       195 |    292 |      323 |    10.2 |                             0 |
| windows only                                                        |       165 |    273 |      285 |    28.7 |                            25 |
| automations                                                         |       168 |    248 |      277 |     7.4 |                            67 |
| managed server install                                              |        93 |    224 |      271 |     9.5 |                           203 |
| migrations                                                          |       150 |    247 |      269 |     7.6 |                            43 |
| plugins                                                             |       133 |    252 |      266 |    29.8 |                           130 |
| external conversations                                              |        77 |    155 |      265 |    28.5 |                             5 |
| pi/omp                                                              |        86 |    193 |      202 |     6.7 |                           108 |
| opencode/opencode2                                                  |       113 |    197 |      201 |     5.4 |                            66 |
| github                                                              |       106 |    165 |      189 |     8.2 |                           327 |
| muse                                                                |        36 |    122 |      183 |     5.4 |                            25 |
| npm undici                                                          |        24 |    174 |      174 |     5.0 |                           117 |
| mcp servers                                                         |        73 |    116 |      118 |     7.6 |                           107 |
| npm yaml                                                            |        72 |    117 |      117 |     3.9 |                             0 |
| emulator (phones)                                                   |        93 |    108 |      113 |     3.0 |                            44 |
| agent CLI update                                                    |        41 |     89 |       90 |     7.2 |                             4 |
| ports                                                               |        34 |     55 |       83 |     2.8 |                            10 |
| macos only                                                          |        47 |     79 |       80 |     2.9 |                            12 |
| grok                                                                |        47 |     67 |       77 |     3.8 |                            18 |
| qwen/qoder/kilo/mimo/minimax/codebuddy/auggie/deepseek/command-code |        65 |     77 |       77 |     6.4 |                            14 |
| speech                                                              |        55 |     71 |       72 |     4.5 |                           141 |
| hermes                                                              |        28 |     71 |       71 |     6.7 |                             7 |
| google                                                              |        37 |     69 |       69 |     2.2 |                           120 |
| slack                                                               |        27 |     69 |       69 |    11.5 |                             8 |
| droid                                                               |        56 |     64 |       66 |     2.2 |                             1 |
| skills                                                              |        47 |     63 |       63 |     1.8 |                           387 |
| composio                                                            |        27 |     49 |       52 |     2.1 |                             3 |
| npm ws                                                              |        14 |     51 |       51 |     9.1 |                             0 |
| telegram                                                            |        18 |     43 |       48 |    21.1 |                            80 |
| dsh                                                                 |        27 |     45 |       47 |     2.0 |                             1 |
| webhooks                                                            |        22 |     37 |       37 |     1.6 |                             4 |
| copilot                                                             |        21 |     27 |       34 |     2.1 |                            21 |
| keybindings                                                         |        14 |     30 |       30 |     1.7 |                             0 |
| zcode                                                               |        20 |     29 |       29 |     1.6 |                           101 |
| feature education                                                   |        14 |     24 |       24 |     1.2 |                             0 |
| lark                                                                |        11 |     24 |       24 |     0.6 |                           184 |
| npm diff                                                            |        19 |     24 |       24 |     1.0 |                             0 |
| themes                                                              |        16 |     24 |       24 |     4.9 |                             1 |
| artifacts                                                           |        15 |     24 |       24 |     0.6 |                            25 |
| npm semver                                                          |        22 |     21 |       21 |     2.8 |                             0 |
| linear/jira/gitea/bitbucket/azure                                   |        23 |     19 |       21 |     1.0 |                           296 |
| kimi                                                                |        14 |     21 |       21 |     1.2 |                            15 |
| npm stream-json                                                     |         5 |     17 |       20 |     1.5 |                             3 |
| npm jsonc-parser                                                    |         6 |     18 |       18 |     0.7 |                             0 |
| kiro                                                                |        13 |     18 |       18 |     0.7 |                             0 |
| cursor agent                                                        |         6 |      9 |       14 |     0.9 |                             1 |
| devin                                                               |        11 |     13 |       13 |     0.6 |                             0 |
| amp                                                                 |         5 |     12 |       12 |     0.1 |                             0 |
| computer use                                                        |         3 |     11 |       11 |     0.2 |                            26 |
| gemini                                                              |         8 |     11 |       11 |     0.5 |                            11 |
| cline                                                               |         6 |      5 |        5 |     0.3 |                             0 |
| gitlab                                                              |         5 |      4 |        4 |     0.1 |                            87 |
| goose                                                               |         2 |      3 |        3 |     0.2 |                             0 |
| discord                                                             |         2 |      2 |        2 |     0.1 |                             2 |

## What a megabyte costs

- Running a module at start: about 1.2 MB of heap per MB of code. Measured by running 13.0 MB of the unloaded modules in a running server: heap 236.3 to 252.3 MB, twice the same.
- Being in the file at all: about 5.5 MB of private memory per MB. Measured by leaving out all code that did not run at start (31.6 to 16.1 MB): private memory 40 s after start fell from 254.3-255.1 to 168.4-170.4 MB in 4 starts each, taken in turn, with a saved compile cache. The compile cache fell from 21.0 to 12.4 MB.

So loading a feature later but from the same file saves little. Moving it to its own file saves most of its cost.

## Limits

- The smaller server can't load the left-out features. It is a measurement, not a build to ship. With separate files the saving shrinks by whatever a session really uses, which is not measured.
- Only the Node server on x64. The Bun server is not measured.
- Assignment to a feature is by path name; shared code with a neutral name counts for no feature.
