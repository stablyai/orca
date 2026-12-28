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
