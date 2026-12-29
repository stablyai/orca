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

## Node server, result (run 52511925827)

Private memory, both sessions per stage (`chat` just after the first answer):

| MB                                                | first    | chat     | quiet    | work     |
| ------------------------------------------------- | -------- | -------- | -------- | -------- |
| Total                                             | 280, 276 | 554, 528 | 371, 372 | 391, 394 |
| Returned by the forced hand-back                  | 2, 3     | 87, 85   | 59, 96   | 94, 107  |
| Returned by the collection and a second hand-back | 27, 30   | 121, 103 | 9, 7     | 6, 8     |
| Left                                              | 251, 243 | 345, 340 | 303, 269 | 291, 279 |
| of it JS heap in use, main and workers            | 156      | 193, 182 | 156      | 164, 163 |
| of it glibc in use, with SQLite                   | 34, 35   | 46       | 37, 38   | 38       |
| SQLite                                            | 0.7      | 5        | 3        | 3        |

- The lasting 100 MB are memory the allocator keeps. In use, the server holds 26 to 52 MB more than after the first hand-back.
- After the first hand-back the server used 8 to 10 s of processor time in 12 minutes, most of it for the chat, the new workspace and the settings pages. In quiet minutes it uses 0.1 to 0.5 s a minute, so 30 s take one to several hours.

## Bun server, result (run 52519442729)

One session per stage, same desktop, same main.

| MB                                                                   | first | chat | quiet | work |
| -------------------------------------------------------------------- | ----- | ---- | ----- | ---- |
| Total                                                                | 67    | 171  | 79    | 83   |
| Returned by `Bun.shrink()`, a collection and a second `Bun.shrink()` | 2     | 66   | 3     | 3    |
| Left                                                                 | 65    | 105  | 76    | 80   |
| of it JS heap in use, main and workers                               | 22    | 35   | 26    | 28   |

- The lasting 100 MB do not exist there. After work it holds 83 MB against 391 to 394 MB on Node, and a forced hand-back gets 3 MB. It gives the memory of a chat back by itself within minutes.
- So the growth trigger is not needed on Bun.
- SQLite and the allocator's own numbers can't be read there.
