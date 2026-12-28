# Release check of linux-server and linux-server-arm64 on v1.4.325 (tag commit baae60bf2c9). Written before the published server files existed; never loosened.
FILES    The published v1.4.325 .deb (x64, arm64) and the published orca-server-bun-linux-{x64,arm64}.tar.zst from the release. The app downloads the server itself from the release address. Nothing is served locally except in F and G.
SWITCH   Only a policy file in the test profile's cache (rolloutPercent 0, app opted in). raw.githubusercontent.com is blocked on the runner. The live policy is neither read nor changed. Telemetry off.
VERDICTS linux-server = every part on x64; linux-server-arm64 = every part on arm64. One failed step fails that switch.
         A step that also fails in the Node run of the same build (part A, mode node) is "same as today": reported, does not fail the switch. A fault of the script is reported and that job is run again once; both runs are named.
A FILES  The .sha256 beside each file is right; the program on the host has the SHA-256 of the program in the published file; VERSION in it says 1.4.325 and the chip. The app checks size, SHA-256 and identity (there is NO signature on the Linux
         files; the check is HTTPS plus the checksum from the same release).
B DRIVE  lab/ui/drive.mjs from the published 1.4.324 with live terminals on its Node server, modes bun and node, every step passes: first connect on Node, update of the app (same shell processes before and after, none lost), Bun installed beside,
         switch at the next connect, reboot, 60 s network drop, kill -9 of the server, heavy output, chat, files, git, browser, opt-out back to Node with the same shell and the download gone from the desktop, removal.
C CRASH  4 live terminals. First SIGSEGV of the server: Bun again. Second within 10 minutes: Node, by itself. All 4 shells are the same processes, a terminal takes a command, the host's record names the failure, and after a restart of the
         app and a new connect the host is still on Node.
D HANG   4 live terminals, server up for over 3 minutes, then frozen (not paused by a signal, which the app excuses on purpose). Within 12 minutes and without a click the host serves on Node; same 4 shells; still Node after an app restart.
E DISTRO Alpine 3.22 (musl) and Ubuntu 18.04 (glibc 2.27) with the switch on. x64: both work on Node with no Bun server on the host, also after a reconnect. arm64: Alpine the same; Ubuntu 18.04 is refused with the message that no Orca runtime
         supports it, as today without the switch.
F DAMAGED A server file with one changed byte and its true .sha256: never reaches the host, Node goes on, the terminals live.
G WRONG  A whole, valid server file of another version with its own right .sha256: the same.
H MEMORY starts.mjs short form, fresh copies, 2 runners per chip, v1.4.324 Node, v1.4.325 Node and v1.4.325 Bun on each. Bun server's own memory 6.5 min after start and after work is at least 100 MB below both Node servers in every runner.
TIMES    First connect and the switching connect are shown for Bun beside Node; no rule on them.
REHEARSAL on the adhoc build of df685fdae38 and its own server files checks the scripts only (served locally, because the app downloads only for full releases).
