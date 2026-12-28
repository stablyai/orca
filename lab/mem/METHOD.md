# Memory: what each setup holds, and what it needs. Written before any run; not changed after results are seen.
Build: adhoc of main df685fdae38. Setups on an SSH host: node, bun (server on Bun, daemon on Node), bun-daemon (both on Bun).
SAMPLE   5 jobs on x64 and 5 on arm64. Each job runs all three setups on one runner, each with a new container and a new app profile, in rotated
         order. Every number is the median over jobs, shown with min and max. A setup differs from Node only if it does in every job or all but one.
         Lost sessions are reported and not replaced, unless the test script itself was at fault.
HOST     Debian 12 container, no Chromium (a small server), no swap, 3 terminals. `sync` before each reading, because unwritten program pages count as dirty.
READ     /proc/PID/smaps of every process of the user: own memory (Anonymous), clean file pages private / shared, dirty file pages, swap, split into the program file
         and the rest; and the container's memory.current / memory.stat.
PHASES   idle 120 s; 10 s and 120 s after work (3 x seq 1 1000000, 40 file reads, git); 10 s and 180 s after a 60 s network drop; 10 s and 180 s after kill -9 of the server.
NEED     Then the container's memory limit goes down: 640 576 512 448 416 384 352 320 288 256 240 224 208 192 176 160 144 128 112 96 MB, no swap. At each limit three rounds of:
         seq 1 1000000 in a terminal, and 60 calls to the server. A limit is NOT ENOUGH when a process is killed, a call or the output times out (60 s), or the median output time
         or the median of the rounds' p95 call time is over 1.5 x the same session's value without a limit (and over it by 300 ms / 30 ms).
         Need = the smallest limit with no failing limit above it.
SHARE    To explain a daemon's size: the same daemon process is read beside its server and again 5 s after the server is killed, before the new one is back.
DESKTOP  4 jobs, order node bun bun node. 5 terminals, app open: idle 60 s, 60 s after work, and 30 s after the app is closed. Daemon and the whole app are read.
         Need: MemoryMax of the daemon's own scope 128 112 96 80 72 64 56 48 40 32 MB, same failure rule with the terminal output only.
WORTH IT linux-server alone is worth it for memory only if its need is at least 32 MB lower than Node's on both chips. The same for both switches together.

CHANGED after trial round 9 (script checks only, its numbers are not used), before any counted round: the page cache is emptied before each host and each desktop session
starts, because program pages cached earlier were charged to no limit and looked free; the daemon switch file must be on the host before the restart; the desktop
limits go on to 24 16 12 8 MB, because Bun passed the lowest one. A limit that the kernel refuses to set counts as not enough.

CONTROL, added before any counted round: every job runs Node twice (node, node2), so four setups in rotated order. Setups run one at a time, each in its own
container whose server files are uploaded anew, so no two setups map the same files. The two Node sessions must agree within 8 % on own memory, program file
pages and the container total, and within one limit step on need; else that job's memory is reported as unproven.

SAMPLE, raised before any counted round: 6 clean runners on x64 and 6 on arm64 (each: node, bun, node2, bun-daemon), and 4 for the desktop. Counted rounds are 1-6 and 1-4.
"All but one" keeps its meaning. Each process also reports device:inode of its program file, to show which processes share one.
ARM64: the app never turns the Bun daemon on for arm64 hosts, so `bun-daemon` there is set by hand in the host's switch file: a what-if, not something users can get today.

STARTS, added after the first counted rounds and before any run of this part. Another study saw a fresh copy of the Node server hold about 127 MB more on its first start than after a restart.
The counted rounds 1-6 only read the second start (idle, work, network drop) and the third (after the kill, and NEED), so they show LATER STARTS only and are reported under that name.
Users get a fresh copy with each install or update, so the first start is the comparison that counts. New rounds, 6 clean runners on x64 and 6 on arm64, node / bun / node2 / bun-daemon in rotated order:
fresh copy, FIRST START: idle 120 s, work + 120 s, then NEED with the same limits and rules. Then the host restarts with an empty page cache: LATER START, the same readings.
Every reading notes how often this copy was started (distinct server processes) and the files in its compile cache. First and later starts are never pooled. All values of the Node servers are shown, not
only medians. No saving is claimed for a start kind if its Node values fall into two levels.
A flood that stops without memory pressure (no kill, < 100 MB re-read, same processes) is the frozen flood of lab/stall. It is counted and reported, and that limit is tried once more in a new terminal.
WORTH IT is judged on the first start, and the later start is given beside it.

LAUNCH   Every server is started by the released app over SSH; no script starts one. Each reading now stores GLIBC_TUNABLES / ORCA_HOST_MALLOC_TUNABLES from /proc/<pid>/environ of every process (setting of #85833, in both builds: c6a75664edf is an ancestor of df685fdae38 and 5abb14c862d). A Node server without it does not count as Node.
         Round 0 also runs `node-plain`: the host's user sets GLIBC_TUNABLES to a harmless value, so Orca leaves its setting out. It only shows how large that effect is; it is no baseline.

QUIET    A Node server returns unused memory by itself (#79078, in both builds) once its loop was quiet for two minutes in a row and it had used 30 s of CPU since the last time; else it looks again after 2, 4, 8 and at most 15 minutes. Bun never does this.
         So STARTS reads 30 s, 2 min and 6.5 min after a start, 10 s, 2 min and 6.5 min after work, and in the later start also 19.5 min after work; each with the server's age and CPU seconds. "Soon" is 10-120 s, "steady" is 6.5 min or later. STEADY decides the rollout; soon is given beside it.
         The counted rounds 1-6 only have readings of 10 s to 3 min after an event. They are "soon" numbers and decide nothing alone.

EXTRA    Written before any reading of rounds 1-6 was looked at; only the red steps were. The frozen flood (known, #85932 / #85934, on Node and Bun alike) and the app's stop after three kills by my own limits lost whole steps, mostly later starts of Node.
         Rounds 7-12, both chips, same steps and rules: a frozen flood is repeated in a new terminal (counted), and the host restarts only after the app's 10 minutes. All complete readings of rounds 1-12 count, none is dropped for its value.

RELEASED, written before any run of this part. Adds the last release (v1.4.324) and the desktop's steady state; lab/old/run.json.
         SSH: setup `node-324` is the published v1.4.324 app with its own Node server, launched by that app (no malloc setting, since #85833 came later; the idle trim #79078 is in it). Checked in /proc/PID/environ. It runs the STARTS
         steps and rules unchanged, beside a `node` session of today's main on the same runner, in rotated order. 6 clean runners on x64 and 6 on arm64. The `node` sessions must agree with those of rounds 1-12 within 8 % on own memory
         (medians) and one limit step on need; only then are node-324 and the Bun setups of rounds 1-12 compared across runners.
         DESKTOP: 6 clean runners on x64 and 6 on arm64, four sessions each in rotated order: node, bun (main), node-324, node2 (main again, the control). 5 terminals, app open: 60 s and 6.5 min idle; 10 s, 60 s and 6.5 min after work
         (3 x seq 1 1000000); 30 s after the app is closed; then NEED of the daemon's own scope as before. Steady is the 6.5 min reading and decides; the rounds before only had 60 s ones. Each daemon's environment is stored.
         WORTH IT for the desktop daemon: its need and its own steady memory are both lower than Node's in every runner or all but one, on that chip, and the whole app's PSS is not higher by more than that.
         Round 0 is a trial with waits cut to a tenth (TRIAL=1). It only checks the scripts; its numbers are not used.
#88510   The draft gives Node servers no malloc setting but one trim at start-up, and Linux Node daemons always the setting. Not built here. Its server lies between node-324 (no setting, idle trim) and node; its daemon beside a Bun
         server is the daemon read beside a Node server (has the setting). The conclusion is said to hold under #88510 only if it holds against both ends.
         After the x64 trial, before any counted round: if the host's server stays stopped after the limits killed it, the script disconnects and connects the host, as the app asks (noted as `reconnected`). Counted rounds are 1-6 of each kind.
