# Rule: the signed build and the fallback (PR #90396)

Written on 28 December 2026, before either run. `after` is the PR (`6e424de1b99`).

## A. Signed build

The adhoc build of the PR against the hourly build `453d702` (main, one unrelated commit after the PR's base). Machines: macOS 15 and 26 on both chips, 27 on Apple. All of these must hold:

1. In the PR's app, the server package holds `bin/orca-process-query` for `darwin-arm64` and `darwin-x64`: that architecture alone, executable, `codesign --verify --strict` passes, the app's own team ID, hardened runtime, a secure timestamp.
2. The app passes `codesign --verify --deep --strict` and Gatekeeper's check, and is stapled.
3. Every other signed file has the same identifier, team ID, flags and entitlements as in the hourly build. The two helpers are the only signed files added, and none is missing. The app's designated requirement is the same.
4. The signed app installs its server over SSH for a new user. That server is on Node, runs the helper from its own package as its child, and starts five chats that all answer. Its log has no "orca-process-query unavailable", and while the chats start it starts no `/bin/ps` of the process reader (`/bin/ps` with `-p`, or the whole table).
5. Control: the same steps with the hourly build show no helper, and do show the warning or `/bin/ps`. Without that, point 4 proves nothing on that Mac.
6. The privacy system (TCC) logs no request that names the helper, and no kind of prompt that the hourly build does not cause too.

Size is reported, not judged. A step that could not run is reported as untested, not as passed.

## B. Fallback

Today (`before`): the helper is missing, two to four reads are refused, then the built-in reader takes over. Each variant is `after` with its helper changed: missing, not executable, not a program, exits at once, hangs, unsigned and so killed at start (Apple), the other chip's (Intel). Five chats per server, about 60 minutes.

A variant behaves **as today** if in every round the built-in reader takes over (reads that succeed in the server's own process), and its median ownership check is at most 20% longer than on `before`. If the built-in reader never takes over, it does **not** behave as today, whatever the chats do. Failed chats are counted and named, but this run is too short to compare rare failures.

Expected from reading the code: missing and not executable behave as today. A helper that starts and then ends, is killed or hangs does not.

## Changes before the second run, 28 December 2026

- **What the first fallback run showed (52385676321, Apple):** the server with the missing helper did not start at all: "The bundled Orca artifacts are incomplete or altered". The helper is now a listed file of the package, and the server checks all of them before it starts. So the expectation above was wrong for "missing": it is **not** as today, where nothing notices. No round was run; the Intel half ended the same way before I could cancel it. The unsigned helper also ran, so it did not show a program that macOS kills.
- **B is split.** B1: a changed package (missing, not executable, altered bytes): does the server start? B2: an intact package whose helper cannot do its work. The server is pointed at a stand-in through `ORCA_DARWIN_PROCESS_QUERY_BIN`: not a program, exits at once, kills itself at start, hangs, the other chip's (Intel). The criteria for "as today" stay as written.
- **New in A, point 7, reported and not judged:** after the chats the helper is deleted on the host, the server stopped, and the app connected again. Does the app put the helper back, and does the server run?
- **The baseline of A** is the hourly build `v1.4.327-hourly.202612282001` (`158a914`), because the hourly build of `453d702` failed for Apple. It is older than the PR's base, so a difference in point 3 is checked against the commits between them.

## Lost file, added 28 December 2026 after the first signed Mac (macOS 15, Apple)

There the app did not put the deleted helper back, and the server did not start. Question: is that how any missing file of the package behaves today? Control: the hourly build loses `orca-provider-exec`, which it already ships. The PR's build loses `orca-process-query`. Three connects each, with 90 seconds for a repair. If the control stays down too, the behaviour is not new, but the PR adds one more file that can cause it.
