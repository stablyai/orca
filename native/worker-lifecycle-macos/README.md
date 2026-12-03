# macOS worker lifecycle transport

This executable has two roles: a host-controlled broker and a stdio MCP client.
It exposes only `worker_done`, `heartbeat`, `check`, `ask`, `ask_resume`, and
receipt lookup. It does not dispatch Orca RPC,
decide lifecycle acceptance, or own mutation receipts. The host must apply its
restricted principal, current dispatch binding, durable replay admission, and
receipt-only completion window to every forwarded request.

The host must select this transport only for an eligible fresh local macOS
terminal. Other platforms, remote terminals, custom launchers, and restored
terminals retain their existing transport. A failed native gate never falls back
to unauthenticated admission.

Qualification is currently macOS arm64 with matching Orca/Node architecture and
Codex 0.172.0. Mixed-architecture npm launchers, Rosetta and Intel execution are
not verified. A missing eligible payload declines selection; a different
executing image cannot activate against the pinned code identity.

## Build

From the repository root, using the target architecture and deployment minimum
chosen by packaging:

```sh
mkdir -p native/worker-lifecycle-macos/.build
clang -std=c11 -Wall -Wextra -Werror -O2 -c native/worker-lifecycle-macos/PeerIdentity.c -o native/worker-lifecycle-macos/.build/PeerIdentity.o
swiftc -warnings-as-errors -O -import-objc-header native/worker-lifecycle-macos/PeerIdentity.h native/worker-lifecycle-macos/Protocol.swift native/worker-lifecycle-macos/Broker.swift native/worker-lifecycle-macos/MCPClient.swift native/worker-lifecycle-macos/main.swift native/worker-lifecycle-macos/.build/PeerIdentity.o -framework Security -framework CoreFoundation -lbsm -o native/worker-lifecycle-macos/.build/orca-worker-lifecycle
```

Both roles require a valid signature with hardened runtime and no entitlements.
Packaging must sign the generated artifact and preserve this policy for development
builds. There is no unsigned-development bypass. Startup dynamically validates
the executing image and fixes a CDHash requirement; the peer must satisfy that
same requirement through `kSecGuestAttributeAudit`, not a supplied PID/path.

Parser/security-boundary tests use the real protocol implementation without
opening sockets, creating processes, or granting lifecycle authority:

```sh
swiftc -warnings-as-errors -O -import-objc-header native/worker-lifecycle-macos/PeerIdentity.h native/worker-lifecycle-macos/Protocol.swift native/worker-lifecycle-macos/ProtocolTests.swift native/worker-lifecycle-macos/.build/PeerIdentity.o -framework Security -framework CoreFoundation -lbsm -o native/worker-lifecycle-macos/.build/protocol-tests
native/worker-lifecycle-macos/.build/protocol-tests
```

## Host control protocol 2

Version 2 adds the four bounded bidirectional operations. The ready event and
every socket frame require exactly version 2; mixed version 1/2 hosts or helpers
fail closed without a compatibility fallback. MCP's standard protocol version
remains `2025-06-18`. Process audit `version` fields are unrelated to this wire
version and retain their identity meaning.

Start the signed binary with `--broker <absolute-unused-socket-path>` and private
stdin/stdout pipes and its owned node-pty master inherited as descriptor 3. The
parent owns the temporary socket directory and its cleanup. After a successful
exclusive bind, the broker records the new socket's device/inode and removes
only that matching socket on destruction. It never removes a pre-existing path,
a symlink, or a different entry. A crash before capture may leave an orphan for
explicit investigation; there is no sweeper. This check relies on the caller's
application directory being outside worker write access; it does not claim
atomic protection against an unrestricted same-user actor replacing pathnames.
Directory permissions are hygiene, not isolation between same-UID workers.

The broker must be a direct child of the process that actually owns this PTY.
`spawnProcess` calls Node's `spawn` directly through
`src/packages/process-host/src/native-process-spawn.ts`. On macOS node-pty's
`src/unix/pty.cc` uses `posix_spawn` for `spawn-helper`, whose
`src/unix/spawn-helper.cc` then calls `execvp` without another fork. This keeps
the PTY anchor a direct child of the owning main/terminal-daemon process even
when the login/TCC anchor later forks the interactive shell. Start a daemon
PTY's broker in that same daemon, not in main through a proxy. A provider-exec
supervisor or other intermediate parent is not an eligible broker launcher.

Descriptor 3 must be duplicated from that exact live PTY, not reopened by a
worker-provided device path. The broker sets CLOEXEC without changing shared
file status flags, holds the descriptor, and never reads/writes the terminal.
`TIOCPTYGNAME` yields the slave device; its character-device number must match
the shell's current `proc_bsdinfo.e_tdev` with controlling-terminal flags set;
shell mode also checks the anchor directly. This is checked around identity
checks on registration and throughout the connection. Client mode closes
descriptor 3 and never retains a PTY master.
The broker closes its copy on destruction/exit.

Holding the master can delay terminal hangup after the owner's copy closes.
The owner must revoke the broker or close its control pipe as part of PTY
retirement, even when the owner process itself remains alive. Bounded signed
fixtures on Darwin 27.2 verified direct/login shells, other-PTY and non-PTY
rejection, invalid descriptors, retained duplicates, and EOF cleanup. A product
TS/native roundtrip fixture also verified report/receipt and three identity
rejections using a fixed parent with no Orca authority. Actual Codex/daemon
dispatch settlement remains a separate integration gate.

The broker emits `{ "type":"ready", "protocol":2, "pid":123, "version":456 }`.
The PID and audit version are public pins. The host passes them to the client in
an environment-cleared invocation of the same signed artifact:
`/usr/bin/env -i <absolute-binary-path> --client <socket-path> <pid> <version>`.
The parent must set neither dangerous loader variables nor interpreter/plugin
configuration for either role.

Private control messages, each terminated by one newline:

- `{"type":"register","id":"c1","anchorMode":"shell","anchorPid":123,"shellPid":123,"codexNativePath":"/trusted/codex","launcherPaths":[]}`
  is accepted once. These values must come from the owning PTY provider before
  the command is written. Paths must refer to host-selected signed executables.
  Up to four allowed launcher image hashes may be registered; at most one
  launcher process is allowed in any ancestry chain. Response:
  `{"type":"registered","id":"c1","anchorMode":"shell","anchorPid":123,"anchorVersion":456,"shellPid":123,"shellVersion":456}`.
  The host must compare these pins with its current owned PTY process and
  incarnation before command delivery; PID inputs alone do not prove ownership.
  `anchorMode` is required and accepts only `shell` or `login`; the reply echoes
  the accepted mode. Login mode's `anchorVersion` is a kernel unique-info
  idversion, not a read audit token. Shell/owner/helper audits remain real Mach
  observations. No Mach failure automatically selects login mode.
  The C gate consumes its single registration attempt even on failure. Roots
  and peer attachment remain disabled until all identity and code policies pass;
  a failed policy cannot be retried on that gate.
- `{"type":"activate","id":"c2"}` is accepted once, after registration and
  after the host has persisted dispatch authority. Response:
  `{"type":"activated","id":"c2"}`.
- `{"type":"revoke","id":"c3"}` closes the connection, responds with
  `{"type":"revoked","id":"c3"}`, and exits. It cannot reactivate.
- `{"type":"response","id":"r1","result":{"ok":true}}` answers exactly
  the outstanding broker request. `result.ok` must be a JSON boolean. The MCP
  reply preserves the object and uses `isError = !result.ok`. The host must set
  `ok:false` for a rejected lifecycle report; a successful receipt query may
  use `ok:true` while explicitly reporting pending/unknown.

The broker emits one request at a time:

```json
{
  "type": "request",
  "id": "r1",
  "operation": "worker_done",
  "requestId": "worker-request-1",
  "outcome": "succeeded",
  "body": "Report text"
}
```

Receipt lookup has only `type`, `id`, `operation:"receipt"`, and `requestId`.
The additional request arguments are strict and contain no caller-selected
dispatch, run, sender, destination, or RPC method:

| Operation    | Arguments in addition to `requestId`               | Meaning                                                                                              |
| ------------ | -------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| `heartbeat`  | none                                               | Record freshness for the current dispatch; no completion or authority extension                      |
| `check`      | optional `waitMs`, integer 0–60000                 | Consume and acknowledge only the current dispatch mailbox                                            |
| `ask`        | `question`, nonblank and at most 32768 UTF-8 bytes | Save a question for the owning run's current coordinator without waiting                             |
| `ask_resume` | `questionId`; optional `waitMs`, integer 0–60000   | Consume an answer only after the host proves that the question belongs to the bound run and dispatch |

Omitted `waitMs` remains omitted on the wire; the host defines the default.
`questionId` has the same visible-ASCII bound as `requestId`. Neither native
validation nor a supplied question ID proves question ownership. The host must
perform that check and revalidate authority after waits and before committing
mail/answer consumption. Oversized responses must be rejected before committing
consumption; native rejection after a commit cannot restore unread mail. The host
selects an ordered prefix under a 48 KiB result budget. A single mail projection
over 40 KiB becomes an explicit `contentOmitted` notice with its original ID and
encoded size, before consumption commits. The original body remains stored;
acknowledging the notice is not full-content delivery. Ask the Coordinator for
smaller replacement messages. Restricted questions reject oversized answers
before committing, leaving the question pending for a shorter reply. Ordinary
mail and unmarked questions retain their existing contracts.

Each grant retains at most 256 request identities without eviction; the last
slot is reserved for `worker_done`. A proven failure before any durable receipt
write attempt may retry the same ID. After any possible write, that identity
can only replay a saved receipt; absence or uncertainty never authorizes a fresh
effect. Heartbeat spacing is enforced at receipt admission. A daemon reaching
its 1024-attempt limit may retire only through its existing `shutdownIfIdle`
guards and the same authenticated incarnation; the failed launch is not retried
or routed around the restricted channel. A busy daemon is not stopped.

Broker request `id` is a monotonically increasing `rN`, unrelated to the durable
worker `requestId`. The host derives task, dispatch, run, sender, destination,
subject, and payload; none are accepted from the client. Native acceptance is
not a grant to execute the request. Every host handler must revalidate authority.

After each successful nonce exchange, before any application request, the broker
emits `{"type":"authenticated","codexPid":123,"codexVersion":456}`. The host
binds that native generation to its registry. Reconnection can only report the
same pinned Codex generation; it cannot replace it or restore revoked authority.

MCP negotiates protocol `2025-06-18`, supports initialize/ping/tools/list/tools/call,
and publishes explicit mutation annotations. All four new tools, including
`ask_resume`, declare `readOnlyHint:false`; receipt lookup remains read-only.
It does not automate approval. `_meta` is bounded, ignored, and never forwarded
as authority. One pending tool call blocks another tool call, while `ping` and
`tools/list` remain responsive. No RPC, resource, prompt, or reply entry point is
added. MCP cancellation matching the pending request closes the connection;
unrelated or late cancellation does not. Cancellation does not undo a durable
mutation or cancel a saved question. A lost response stays unknown to the worker.

## Gates and limits

- Hold task-name rights across checks; compare held and freshly looked-up audit
  tokens and PPIDs before/after each check. The explicit protected-login anchor
  uses the narrower exception below. Start time is not authentication.
- At broker startup, pin its actual parent as the PTY owner and recheck the
  broker's own PPID/audit. The anchor must be a direct child of that owner.
  Recheck owner/anchor/shell generations on registration and throughout the
  connection; owner exit, exec, or reparenting revokes authority. Same-owner
  replacement PTYs additionally require the held master/device match. The host's
  current ownership/incarnation and unique inventory checks still apply; native
  process/TTY observations alone cannot identify a dispatch.
- Pin the host-owned spawn anchor and shell before command delivery. If distinct,
  shell must be the anchor's direct child. No replacement or reparent adoption.
- The client's direct parent must match the registered native Codex CDHash. Its
  parent must be the pinned shell, or one permitted launcher whose direct parent
  is that shell. Launcher validation additionally requires explicit failure of
  the Codex CDHash requirement, even if that image is on the launcher allowlist.
  API errors are not a successful exclusion. Nested Codex and arbitrary
  intermediate processes are rejected.
  Pin the first qualifying post-exec Codex generation for the broker lifetime.
- Both socket peers validate the other's current audit token and signed code.
  The 3-second handshake echoes fresh independent 256-bit nonces with exact
  direction/schema/sequence. Every application call and response repeats the
  peer/ancestry check. Root liveness is also checked at one-second intervals.
- Socket and private pipe descriptors are nonblocking and CLOEXEC. This binary
  contains no fork, exec, plugin loader, command relay, or descriptor export.
  `LOCAL_PEERTOKEN` is not treated as immutable or as proof against arbitrary
  descriptor sharing by a compromised executable.
- One active client and one pending call; at most 16 connections and 1,024 calls
  per broker. JSONL frames are at most 64 KiB, nesting is at most 16, and each
  object/array has at most 128 entries. Duplicate keys, including escaped keys,
  unknown command fields, handshake pipelining, and response sequence mismatch
  are rejected. Input and output each have a process-wide 16 MiB budget.
- `requestId` and `questionId` are 1–128 visible ASCII bytes. Body/question must
  contain non-whitespace and be at most 32 KiB in UTF-8; encoded frame limits
  also apply. A host result's
  serialized JSON is at most 63 KiB, reserving space for the largest MCP ID and
  envelope. MCP text is a fixed short pointer; the result appears once in
  structured content. Native size validation and encoding both disable optional
  slash escaping to match the host's JSON encoding. Oversized results are
  rejected before forwarding.
- Preactivation expires after 120 seconds; pending host responses after 120
  seconds; an individual check/answer wait is at most 60 seconds; absolute
  lifetime after eight hours. Host EOF, invalid control,
  expiry, or a pinned generation/parent failure revokes the transport. A broken
  pending connection ends the broker; unknown results are not synthesized as
  successful reports.

## Protected login anchor

Only an explicit host-selected `anchorMode:"login"` uses the protected root-owned
`/usr/bin/login` anchor path. Owner and shell still require held Mach task-name
rights and real audit tokens. The anchor must have effective UID 0, real UID
equal to the pinned owner's effective UID, current PPID equal to that owner,
and a kernel-reported executable path exactly `/usr/bin/login`. Its unique
parent ID must match the owner's unique ID. The shell must have both current
PPID and birth-parent unique ID matching the login anchor, and its controlling
TTY must match the retained master. The root anchor's inaccessible full BSD/TTY
record is not assumed to have passed. The authenticated shell's ancestry and
TTY checks supply that binding instead.

The login, owner, and shell unique IDs and idversions are pinned once. Each check
sandwiches login path/credentials/current-parent observations between repeated
unique-info reads and owner/shell audit checks; owner/shell idversions must match
their real audit versions on both sides. Parent unique IDs alone are insufficient:
XNU's reparent operation updates the current PPID without changing that birth
relationship. Exec, exit, reparenting, identity/ABI failure, and PTY retirement
are not opportunities to adopt a replacement. These are bounded observations,
not an atomic multi-process snapshot or a claim against a privileged debugger.
The protected OS login image, host, Codex, and user shell configuration are trusted.

`PROC_PIDUNIQIDENTIFIERINFO` flavor 17 is a **private ABI absent from the public
SDK header**. The implementation requires exactly 56 returned bytes and checks
the known unique-ID (offset 16), parent-ID (24), and idversion (32) fields.
It does not interpret executable UUID or reserved fields. Reference sources are
[XNU 12377.1.9's private layout](https://github.com/apple-oss-distributions/xnu/blob/f6217f891ac0bb64f3d375211650a4c1ff8ca1ea/bsd/sys/proc_info_private.h#L41)
and [XNU 7195.81.3's older layout](https://github.com/apple-oss-distributions/xnu/blob/xnu-7195.81.3/bsd/sys/proc_info.h#L99),
which differ in the meaning of offset 36. Exec refreshes idversion in
[kern_exec.c](https://github.com/apple-oss-distributions/xnu/blob/f6217f891ac0bb64f3d375211650a4c1ff8ca1ea/bsd/kern/kern_exec.c#L6630);
reparent updates current PPID in
[kern_exit.c](https://github.com/apple-oss-distributions/xnu/blob/f6217f891ac0bb64f3d375211650a4c1ff8ca1ea/bsd/kern/kern_exit.c#L3150).
These sources do not promise runtime support. A matching public tag for the
current Darwin 27.2 kernel has not been verified. Signed product-gate fixtures
on that host passed eight binding/retirement cases; no other OS version is
currently validated. Unknown return sizes and
API/permission failures reject login mode without a PID, start-time, or Mach
fallback. Packaging's deployment target is not evidence of private-ABI support.
Same-size future semantic changes are not guaranteed to be detected. Owner
death, actual PID reuse, and exec of root login itself remain untested.

The native unit tests do not establish Mach/Security behavior, hardened-loader
integrity, actual Codex ancestry, Seatbelt compatibility, MCP approval behavior,
or real worker settlement. Those require signed macOS integration tests and the
existing Orca dispatch/receipt harness. The supported adversary is another
default-sandbox worker, not a compromised host, Codex, shell configuration, or
user-approved unsandboxed process.
