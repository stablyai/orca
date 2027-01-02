# Rule for the hung Linux server checks

Written after pilot run 53232824037, which is not counted, and before the first counted run. Any later change is added at the end with its reason; nothing above is edited.

## Subject

- Published files of v1.4.329 (`orca-server-bun-linux-{x64,arm64}.tar.zst` and the Node server beside it), checked against their published sums. The newest hourly release carries no Linux server files.
- `findHungUnpublishedServer` from this branch's base, called over the product's SSH connection to a real sshd, 180 s minimum age, telemetry off.
- Limits under test: CPU 100 ticks, `wchar` 512 bytes, `write_bytes` 0, server `wchar` in at most 3 looks, 24 looks of 5 s.

## What counts

A check counts only if it ran over ssh2, gave HUNG or OTHER, and the account itself could read `/proc/<pid>/io` of every live process of the server before and after. Otherwise it is INVALID: neither pass nor fail. An ended child (zombie) whose counters cannot be read is the product's problem, not the script's, so such a check counts.

- Hang: unpublished and alive before and after. `main-late`, `publish` and `publish-main` also need a connected terminal daemon before and after.
- Slow start: alive and unpublished for the whole check, and the same process must publish its port after the slowness is taken away. That proves it was working.
- A slow start that was kept needs a reason in the raw numbers (CPU, writes, looks, thread in D or R). Without one it is INVALID.

## Pass

| Cases | Must be | At least |
|---|---|---|
| Hangs: main-early, main-late, loop-early, loop-mid, publish, publish-main | HUNG with the right PID, every time | 5 servers per kind and chip, 2 checks each |
| loop-mid on ext4, ext4 without journal, xfs, btrfs, tmpfs, overlay, NFS | HUNG, every time | 3 servers per file system and chip, 2 checks each |
| Slow: disk-read, disk-upgrade, nfs-read, nfs-upgrade, nfs-outage, nfs-small, sshfs-read, sshfs-upgrade, sshfs-outage, sshfs-small, tmpfs-starved, lock-lease | OTHER, every time | 5 servers per kind and chip |
| Healthy, published | OTHER; the full move leaves it alone | 3 servers per chip |
| Full move with a hung server | server stopped, record names the Node server | 3 per chip |
| Counters hidden | OTHER, reported as CANNOT-ANSWER, never as a pass | 3 per chip |

One counted FAIL fails its row. A row with too few counted checks is "not shown". Checks on one server are not independent, so n is given in servers.

## Each limit

- A limit **holds** if no counted hang was kept because of it and no counted working start stayed below all limits.
- It has **margin** if the largest hang is at most half the limit.
- A better limit must separate all counted hangs from all counted working starts by a factor of at least 2 on the signal it uses, on both chips. One that only fits the late hang is not proposed.
- For that choice, each look is stored per process: bytes, calls, CPU, reads, and where its threads wait.

## Verdict

The switches may be raised on this evidence only if every row passes. A missed hang and a working start taken as hung are both product results. The second is the worse one, because it stops a working server.

## Not decided here

- `healthy-nofile` (a healthy server whose port file was lost) and `bounded-*` (waits the product ends by itself) are reported, not judged.
- `trace-*` runs under strace and is never counted.

## How each state is made, always outside the product

| Kind | Stand-in |
|---|---|
| main-early, main-late | a file that the main thread reads is a pipe nobody writes to, before / after the daemon is connected |
| loop-early, loop-mid | the same for a file read in the background |
| publish | standard output is a full pipe nobody reads, so the port is never published; all late timers run |
| publish-main | as publish, then a debugger parks the main thread in `pause()` and detaches |
| disk-* | ext4 on dm-delay; 200 MB profile, or its upgrade from the old single file |
| nfs-*, sshfs-* | real NFSv4 or sshfs through a relay with delay, byte rate or a full stop (outage) |
| *-small | new profile over a 1.5 s delay, kept in memory on the far side |
| tmpfs-starved | data in tmpfs, 0.1% of one core once the server holds its lock |
| lock-lease | another process holds a file lease on the profile index |
