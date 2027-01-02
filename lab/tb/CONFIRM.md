# Confirmation run on today's main. Written before any run of it.

Code: main 253c676b1e33, the fix bf094b508e47 (the same patch as in the counted runs), the released 1.4.330 (7ab6a84d2861e2ce12952b36a4c42b488b8d8674). Any stop that fails blocks the PR. No limit is loosened afterwards.
Setups: win-on, cross-win-on, mac-arm64, cross-mac-arm64. Linux runs locally.

Each stop from RULE.md, 5 times on the fix and 2 times on main; 10 whole takeovers a side, pause shown, not judged. Checks as in RULE.md. New in all modes: at every look each old terminal is listed by exactly one daemon, over every address a daemon can have. A terminal in two daemons fails, on main too.

Modes:

- `same`: 82 to 82.
- `cross`: 82 to 87. Both daemons come from this source, only the number differs.
- `released`: the daemon of 1.4.330 (77) to 82, 5 stops of each kind with the fix and 5 with main as the new one. It is built from the tag's source, not taken from the installer, runs on Node and uses this branch's terminal host; the host's source did not change since. The protection sits in the old daemon, so a released one cannot take its terminals back. So here: whole takeovers, `before` and `hold-go` must pass like anywhere else. In the other stops the old terminals must answer at least as often as with main, a new terminal must open, and none may be in two daemons.
- `chat`: the old daemon runs a chat (a real relay process), so it moves from address 82 to 81 and the new one starts at 82. One stop more, `starts`: the new daemon dies as soon as it runs. Checks as for `same`, and: the chat lives at the end and after the next start, and is in one daemon. After `starts` and `app` either daemon may serve. In `hold-go` and whole takeovers the old daemon stays, for its chat.

Controls on main: after `claimed` and `throws` the old terminals must not answer.
Not covered: a daemon that dies after it is recorded as owner; Mac daemons started by launchd (the lab starts them directly); the packaged app.

A trial with one stop of each kind runs first, because the chat case never ran on Windows or Mac. It is not counted.
If a later main changes files of this path before the merge, a new check is needed, otherwise not.

Trial 53331713417 (not counted): not clean, so the counted run waits.

- `released`: new terminals did not open at the next start, with main and the fix alike: "already running as many terminals as Orca allows". The script opened a new one at every look for 25 s. It now opens one.
- mac, `x-app` on the fix: the closed shell was gone, but the script's first close request failed and its error was not kept; the second said "Session not found". In 2,400 counted stops every first close worked. The errors are now kept with their times, and this stop is repeated alone on Mac until the error is known. Nothing in the rule changes.
