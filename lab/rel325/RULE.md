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

# NEXT RELEASE. Added after #89469 and before any run of these parts. v1.4.325 can't switch the Bun server on (it only knows the retired names), so parts A to H move to the first release with linux-server-v2 / linux-server-arm64-v2.
CORRECTED after the first rehearsal (old adhoc build, no verdict taken from it), because the rule described the product wrongly, not to let a result pass:
         C: a crash is counted when the next server reports it, so crash 1 and 2 give Bun again and crash 3 within 10 minutes gives Node (code: orcad-managed-bun-wake.ts). The rule said crash 2.
         D: moving to Node also replaces the terminal service's front process, as every version switch does. What counts is the 4 shells; the driver's extra check on that process is gone.
         E: the arm64 refusal is the text on the host's card, with "No Orca runtime supports" in the app's log.
         B: the step "a page drawn by the host's own Chromium" is gone. For SSH hosts the app always uses the desktop's own browser, so nothing is streamed there.
CHANGED  Switch names end in -v2. The app is updated from 1.4.325. Alpine, old distro, damaged, wrong version, crash, opt-out: unchanged rules. D (hang after the port is published) is unchanged by #89469 and stays.
U1 HANG BEFORE THE PORT  A real Bun server that is started again (after kill -9, by the app itself) is frozen before it publishes its port. Within 15 minutes, without a click, the host serves on Node; the 4 shells are the same.
U2 SLOW START  The same start, held to 0.2 % of one core until its port is published, so that it takes over 5 minutes: it is never stopped or replaced, it ends up serving on Bun, the 4 shells are the same.
U3 THE 1 SECOND  CPU time of the server and its children over 2 minutes: frozen (U1), slow start (U2), and a healthy idle server (stands for a server that hangs with its event loop alive). The estimate is GOOD if the frozen one uses under
         0.5 s and U2 passes. If the idle one uses 1 s or more, a server hanging with a live event loop would not be replaced: reported as a limit with its number, no fail.
S SHARED HOST  An older app (1.4.324, 1.4.325) that used the host before, and stays open, while a newer app moves the host to Bun with 4 shells and an agent chat. 3 runs per old version on x64, 1 on arm64.
         NATURAL: both open 5 min; 10 reconnects of the old app; two 60 s network drops; 3 restarts of the old app; host held to 15 % of one core for 4 min while the old app reconnects; an agent turn running during reconnects.
         FORCED: the server had to take another port than the one the old app remembers, and both places that name the port are unreadable while the old app connects, then come back (the case named in #89309), with an agent turn running, watched for 8 minutes.
         After each: same server process? which runtime? shells alive of 4? agent turn finished? Bun marked as failed on the host? SAFE for an old version = the healthy server is never stopped in NATURAL in any run. FORCED only sizes the harm.

# v1.4.326 (commit 27524a42ce8). Written before its Bun server files were published and before any run on it.
WHY SHORT It reads only the retired names linux-server / linux-server-arm64, so its Bun Linux server can't be switched on for anyone, whatever this shows. #89469 is not in it, so U1 to U3 don't apply; C, D, E, F, G and S wait for the first release
         with the -v2 names. The old names are set only in the test profile's cache.
FILES    scratch-files.yml, both chips: checksum, version, chip, starts on Ubuntu 24.04, Debian 12 and AlmaLinux 8. All pass, or the file is reported as bad.
NODE     drive.mjs mode node, both chips: published 1.4.324 with live terminals is updated to the published 1.4.326, server stays on Node. This is what users get. Every step passes = the update is safe for Linux hosts in what this covers.
BUN      drive.mjs mode bun, both chips, server downloaded by the app from the release. Every step passes = the published file works in the app. No permission to switch it on.
MEMORY   starts.mjs short, 1 runner per chip, one start each, not a rate: Node server of 1.4.326 no more than 20 MB above that of 1.4.324 = no sign of a regression. Bun at least 100 MB below both (part H).
RERUN    A fault of the script or runner is named and that job is run once more; a product failure is never rerun away.
NOT RUN  An update from 1.4.325: its packages for Linux are gone with its release. Mac and Windows: not here.
RESULT 1 Runs 52387892194 and 52387892187. FILES pass, NODE pass, BUN pass. MEMORY: Node server of 1.4.326 against 1.4.324 after work (390 s): x64 +7.2 MB, arm64 +20.1 MB = over the limit of 20 by 0.1. Bun is 50 to 95 MB below Node, not 100: failed on both chips.
MEMORY 2 Written after RESULT 1, before its runs. RESULT 1 stays as it is and is not pooled in. 4 fresh runners per chip, same script, order of the three versions rotated, no session dropped unless the script failed (named).
         Per chip, median over the 4 runners of (1.4.326 Node minus 1.4.324 Node), server's own Pss, 390 s after start and 390 s after work. Over 20 MB at either point on either chip = REGRESSION in the Node server. 10 to 20 = SMALL INCREASE, reported as one. Under 10 = none seen.
         Bun minus 1.4.326 Node at the same points is reported as a size, no pass or fail.
RESULT 2 Run 52395451374, 8 of 8 runners, none dropped. 1.4.326 Node minus 1.4.324 Node, median of 4, after start / after work: x64 +4.0 / -2.1 MB, arm64 +6.2 / -4.9 MB = NONE SEEN. Bun minus Node: x64 -48.9 / -85.5, arm64 -39.1 / -79.1 MB.
