# Execution Host Boundary

An execution host (this machine, an SSH host, a WSL distro or a paired server) owns the processes, files, credentials and Git checkouts of its workspaces. Everything else, including the desktop app showing them, only observes.

## Losing contact never proves exit

Use three verdicts and no synonyms (`PtyLivenessVerdict` in [`pty-liveness-verdict.ts`](../../src/shared/terminal/pty/lifecycle/pty-liveness-verdict.ts)):

- `live`: the owning host reports the process.
- `exited`: the owning host reported the exit, or answered with a complete listing that lacks the process.
- `unverifiable`: anything else. Timeouts, closed sockets, failed or truncated listings, malformed ids and missing client records say nothing about the process.

Never fold `unverifiable` into a neighbor. Reading it as `exited` strands live work and can start a second agent on the same worktree or transcript. Reading it as zero, empty or missing does the same to counts, listings and snapshots.

- Before a stop, delete, cleanup or respawn, require the host's evidence, or an explicit user override such as Force Delete. A failed stop is not an exit.
- An SSH relay's plain "not found" is not an exit either: a restarted relay forgets its ids. Only its `(process exited)` refusal is proof.
- A listing covers only the hosts it names. No scope means no coverage ([`runtime-listing-host-scope.ts`](../../src/shared/execution-host/runtime-listing-host-scope.ts)).
- Keep the last verified answer through an outage, but don't present it as current.

## Host contact is a separate question

`RuntimeHostContact` in [`runtime-host-contact.ts`](../../src/shared/remote-runtime/host-status/runtime-host-contact.ts) says whether the host answers: `live`, `unverifiable`, `refused` or `retired`. `refused` (the host turned this client away) and `retired` (the pairing was ended) withdraw what the client knew about the host. They still prove nothing about its processes.

## Never substitute this machine

Work for another host must not fall back to running locally, where it could answer for the wrong repository. Unknown, SSH and paired-server hosts throw when the current process does not serve them ([`execution-host-provider-dispatch.ts`](../../src/main/providers/execution-host-provider-dispatch.ts)).
