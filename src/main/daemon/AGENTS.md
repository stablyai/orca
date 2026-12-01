# AGENTS.md — Terminal Daemon

## Endpoint Ownership: Who May Touch the Socket Path

Two invariants govern the daemon's canonical socket path. Read this before changing anything that
links, renames, unlinks or stats it — or that treats its existence as evidence a daemon is running.

> **Only a daemon publishing itself onto the canonical endpoint may mutate that directory entry,
> and only by replacing an entry it has itself just proven dead.**
>
> **No actor removes a name it did not create.**

**Why it exists.** `net.Server.close()` unlinks the pathname it bound with no ownership check, so a
departing daemon deleted whichever socket then sat at the canonical path — including a live
replacement's. The replacement stayed alive hosting PTYs no client could reach, which reads to the
user as terminals that accept keystrokes and never run them. Seven review rounds against the older
"launcher reclaims a dead process's name" shape produced twenty-three defects, all the same
interleaving: a third party observing liveness at T and acting on the directory entry at T+1.

**The protocol** (`daemon-endpoint-ownership.ts`): bind a private `.p<hex>` name → try an exclusive
`link` → on `EEXIST` prove the incumbent dead by connecting → re-check the entry hasn't changed
hands → probe once more → `rename` in one syscall → verify we kept it.

## Traps That Already Cost Us

- **Never collapse "can't tell" into "dead."** Only `connected` means occupied; only
  `refused`/`missing` prove death. A timeout or `EPERM` proves nothing and must decline — treating
  it as death deletes an endpoint still serving every terminal on the host.
- **`link` first, never an unconditional `rename`.** `rename` replaces whatever it finds, so it
  would let a starting daemon destroy a healthy one. `link` fails loudly and forces the liveness
  question.
- **`rename`, never `unlink`-then-`link`.** The latter leaves the name absent between two calls;
  measured across a live handover it gapped on essentially every observation, where `rename` gapped
  on none in ~14,500 probes.
- **Do not identify an entry by `birthtimeMs`.** Node documents it as sometimes holding the ctime,
  filesystems without a birth time report the epoch, and its granularity is often coarser than the
  events it must separate. Three attempts to patch around this produced three more defects; inode
  recycling is now settled by asking whether anything is _serving_.
- **Do not add a sweeper.** Deciding whether someone else's leftover is safe to delete is the
  question this design retired; the last one produced five defects, including deleting a live
  listener's only pathname. Every actor removes its own scratch name on each non-crash path.
- **Scratch namespaces must stay out of released builds' patterns.** Shipped versions sweep
  `^\.b[0-9a-f]{10}$` on age alone with no liveness check, which is why the bind name is `.p`.
  Deleting our sweeper does not un-ship theirs.
- **Never remove the endpoint on shutdown.** A departing daemon leaves a dead entry; the next
  publisher replaces it in one rename.

**Residual risk.** The final probe and the `rename` are two syscalls, and POSIX has no
rename-if-target-is-inode-X. The harm is separately unreachable: a daemon never creates a session
on an endpoint it no longer holds (`daemon-server.ts`), and it drains rather than serving on.

## Protocol Version: Bump Only to Break the Wire

Every `PROTOCOL_VERSION` gets its own socket, so each bump leaves the previous daemon running
until its last terminal and chat agent end. For users who keep terminals open, that is days or
weeks, so bumps on a frequent release train pile up old daemons.

- **Don't bump to ship daemon code.** A same-protocol daemon from an older build is replaced
  once it has no terminals: at the next launch on every platform, and before a new terminal
  mid-session where stale-daemon recycling is on (packaged macOS, orcad everywhere;
  `daemon-replacement-preflight.ts`, `daemon-pty-daemon-recovery.ts`). Until then, new terminals
  get that daemon's code, except shell integration: the app writes its own wrapper tree and names it
  per spawn (`appShellWrappers`, `shell-readiness/shell-ready.ts`). Put spawn-time scripts there,
  not in daemon-only code.
- **Exception:** a daemon fix that must reach new terminals before the old daemon drains (data loss,
  security, a broken spawn) may still bump. Say why in the version comment.
- **Additions are hello capabilities.** A new request type, or a new field an older daemon would
  mishandle, gets an entry in `DAEMON_CAPABILITIES` (`protocol/daemon-capabilities.ts`). Check
  `daemonServes(client.getDaemonIdentity(), capability)` before using it. A new request type fails
  typecheck until `DAEMON_REQUEST_CAPABILITY` names its capability.
- **Old apps still drive new daemons.** A downgraded app speaks the same protocol to a newer
  daemon. Keep every shipped request and field meaning what it meant, and add fields as optional.
- **Bump only for a change an older client or daemon cannot survive.** Examples: removing or
  redefining a request, or changing the hello or the framing incompatibly.
