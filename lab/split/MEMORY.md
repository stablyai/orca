# What the server's lasting 100 MB are

EXPLORATORY, one run, no pass rule. After its first hand-back a Node server with a desktop and four terminals holds about 290 MB, after a first chat answer about 540 MB, after five quiet minutes 369 MB, after more work 395 MB (run 52475831559).

Same main (3501a161685), same desktop session, with a probe in the server and each of its workers that answers once asked. The probe is lab code and is never merged.

Stages: `first` (four terminals, after the hand-back), `chat` (just after the first answer), `quiet` (five minutes later), `work` (after work and five more quiet minutes). At each one:

- V8 per isolate: used, committed, code and bytecode; memory outside its heap; array buffers
- glibc: in use, free (`malloc_info`); SQLite's own count, switched on by the probe before SQLite starts
- the process's mappings (`smaps`), which say what really takes memory

A session ends at one stage with a forced hand-back, a forced collection in every isolate, and a second hand-back. What the first returns was only kept by the allocator; what the collection and the second one return was garbage; the rest is in use. A forced step would change every later stage, so each stage has its own session. Node: two sessions per stage. Bun server: one per stage.

Every 2 seconds the private memory and the processor time of the server are written down, which shows when the hand-back of #79078 runs and how long 30 s of processor time take.

Run 52504175919 measured only half: the probe's native part needed a newer glibc than the host has, so nothing was handed back or counted by glibc and SQLite, and the Bun sessions stopped because a host first gets the Node server. Both fixed; the whole recording is repeated once. Its JS heap numbers and hand-back times remain usable.

Run 52511925827: all eight Node sessions are complete. The Bun job stopped at the same check as before, because my fix had not been applied to the file. Only that job runs again.
