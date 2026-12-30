# macOS terminal permissions across updates

Read this before changing how the packaged macOS terminal daemon is launched, copied or cleaned
up, or before treating a missing executable as a permission denial. Background: issue
[#13921](https://github.com/stablyai/orca/issues/13921); the signed native evidence is in PR #25848.

## Why a signed copy started by launchd

A daemon forked from the app runs as `Orca Helper` and macOS charges its privacy access to the app
at its original path. While an update replaces that path, a daemon that first touches a protected
file is denied, and the denial persists after the new bundle arrives even though System Settings
still shows the grant. A missing executable alone does not cause it: a daemon that already read
protected files keeps working after its old executable is deleted.

So a packaged macOS GUI app starts its daemon from a private copy that the updater never touches:

- Each packaged macOS app ships a signed helper, `Contents/Helpers/Orca Agents.app` (about
  124 MiB): the pinned Node from `src/shared/node-runtime/node-runtime-pin.ts` as its main executable, the
  daemon's `out/main` JS and that slice's node-pty.
  `config/scripts/macos/terminal-host-bundle/macos-terminal-host-bundle.cjs`
  builds and signs it in `afterPack`, boots it through one PTY round trip, and fails the build on any
  layout, Info.plist, OS floor, architecture or signature drift.
- `macos-daemon-bundle.ts` keeps one copy per helper build, named by the helper's CDHash, at
  `userData/daemon-host/macos/terminal-host-<cdhash>/app.noindex/Orca Agents.app`. The helper
  is read from the bundle the running main process executes from, never the whole app. A present
  copy is reused as is. Otherwise the helper is cloned (APFS clone, regular copy otherwise) into a
  `.staging-<pid>-*` sibling, verified once with
  `codesign --verify --strict -R "=<app designated requirement>"`, and published with one `rename`;
  losing that rename to another publisher is fine. An app without the helper falls back to the
  fork.
- `macos-daemon-launchd.ts` runs the copy's Node on the copy's `daemon-entry.js` as a
  non-persistent launchd job, so the daemon has Orca's own identity rather than the UI process's
  replaceable path. The label is fixed per profile and protocol
  (`com.stablyai.orca.terminal.<profile hash>.v<protocol>`). Before bootstrap a stopped job with
  that label is booted out. A running job gets a bounded wait for shutdown and launchd retirement;
  a job still running afterward gets the retired-service recovery below for this protocol's label
  only, and stays fatal unless that recovery releases it; an unreadable job is fatal. `--entry-path` stays the installed
  app's entry, which the replacement preflight compares. The job file is 0600 and deleted right
  after bootstrap, because the environment may hold credentials. It sets
  `AssociatedBundleIdentifiers` to `com.stablyai.orca`, which is how a launchd job not installed
  through SMAppService names the app it belongs to for Local Network access. Readiness is the
  normal authenticated handshake, fenced by the launch nonce.

Node servers, SSH hosts, unpackaged builds, Linux and Windows keep the fork launcher. Adopting an
existing daemon never copies. Telemetry reports a daemon started from a copy as
`spawner_path_class=stable-copy`.

Only Developer ID builds exercise the helper path in practice. A local ad hoc build's designated
requirement is a cdhash, which the helper (a different binary) cannot match, so it falls back to the
fork.

## The Bun helper

`macos-daemon-v5`, and `macos-daemon-v5-x64` on Intel (both off by default), run the daemon on Bun AOT instead of Node. Names with `jit`
are historical: the first version had a JIT. The provider
relay stays on Node, and so does every install the switch does not select.

- **Same identity.** `macos-daemon-jit-host-bundle.cjs` builds a second `Orca Agents.app` from the release's
  own Node helper: the same Info.plist, signed native helpers, identifier, team, entitlements and executable
  UUID. The sealed `OrcaAgentsRuntime` key tells the two apart. Any other difference fails the build.
- **Separate download.** It is a release asset, not part of the app. Selected installs fetch it in the
  background for the running version, and for the next one as soon as an update is offered
  (`daemon-jit-delivery.ts`). It lands beside the Node copies, so macOS sees the same kind of path.
- **Hourlies.** `publish-hourly-mac-daemon-jit-runtime.yml` compiles the helper beside each hourly. The hourly's app job
  signs it like the Node helper and notarizes both in one submission, because Apple asks for at most 75 a day. If the
  helper is late or refused, the app is notarized alone and that hourly stays on Node. Set the repository variable
  `ORCA_HOURLY_MAC_DAEMON` to `off` to stop all of this.
- **Nothing downloaded runs early.** `macos-daemon-jit-install.ts` checks the size limits and checksums, unpacks
  regular files only, requires the running app's designated requirement plus notarization, then the sealed
  version and kind. Only then does the self-check run. The `ready-for` file marks a copy that passed.
- **A terminal never waits for it.** A launch uses a ready copy of the running version or starts Node as
  before, and nothing replaces a running daemon. A copy that passes its checks and still fails under launchd
  falls back to Node after at most 15 s, and turns the switch off for that version.
- **Node's copy is ready too.** Verifying it takes 9 to 18 s on Intel, time a launch may not have before it forks. So once
  the Bun helper is ready, the same background task copies and verifies Node's. Its `standby-for` file keeps it
  for as long as that version's Bun helper. The first start after an update comes before this task.

## How starts end in the field

`mac_daemon_start` is one start of the terminal daemon in a packaged app, sent once it answers. A start that
throws is `daemon_start_failed` instead. Forks, declined handovers and every start that tried Bun are always
sent; launchd starts on Node are a 10% sample with `sample_rate`, so weight them when working out a fork rate.

- `outcome`: `launchd`, `fork`, or `handover_declined` (an update kept the old daemon, because the new one could not
  use launchd). `reason` says why launchd was not used.
- `runtime`: `node_after_bun` means Bun was tried first and failed. A fork runs on Node too.
- `node_copy`: `ready` (checked before this start), `made` (checked during it) or `unfinished` (it failed or
  ran out of time first).
- `first_after_update`: absent on the first start that keeps this record, such as a new install.
- `duration_ms` runs from the first launch step until the daemon answers, including a failed Bun attempt.

`daemon_start_failed` names a `cause` and the `stage` it failed in, on every platform. `startup_timeout` means the
60 s limit ended the start, so read its `stage`. `duration_ms` runs from the start itself, not from the app's:
a first terminal can ask for it much later (`on_demand`).

## Why the helper is `com.stablyai.orca`

TCC records grants against the designated requirement, which for Orca is the identifier plus team.
Signing the helper with the app's own identifier lets it inherit every existing grant, including Full
Disk Access, which a user can only add by hand. A distinct identifier would be a new client: new
folder prompts naming it, and a new Full Disk Access row for every user.

The helper's bundle, executable and display name are `Orca Agents`; its identifier, signing team
and designated requirement still match Orca.app. This names the existing terminal-agent process
without changing its privacy client. Supported local macOS native chat providers also start
under the independent host when it supports provider spawning and its executable can be resolved:
the host starts the app's native provider owner (`orca-provider-exec`) and connects every owner
pipe back to the app, so the app owns, stops and recovers the chat exactly as on a direct launch
and a host restart does not end it. Older or unsupported hosts, an unavailable host executable,
failed connection or ping checks, fork fallback and remote/server routes keep direct launching. An
adopted older daemon keeps its original name until it exits; the fork fallback and Windows names
are unchanged.

Before each hosted provider launch, the actual authenticated host enumerates the working folder.
Only a successful read permits hosted launching; a denial, unknown result, timeout or unsupported
probe keeps the existing direct launch before any hosted spawn is sent. Confirmed host denial
uses the same folder-access notice as terminals when the app itself can read the folder. A later
successful host read clears stale denial evidence. This checks the working folder at launch time;
it cannot predict access to other folders a tool might later open or a grant revoked after launch.

## Why the terminal host answers for its terminals

Terminals belong to `orca-terminal-host`, which outlives the daemon that started it. macOS keeps
naming that daemon as their responsible process, and Local Network access looks the responsible
process up by PID on every connection, so once the daemon exited (an update, a crash) every terminal
under that host lost the local network until the host itself exited (#63342).

Settings > Experimental > "Keep local network access in terminals" fixes that and is off by default. When
it is on, the detached host restarts itself in place, with the same PID, files and environment, as its own
responsible process (`native/orca-terminal-host/src/mac_responsibility.rs`). When it is off, the daemon
stays responsible, as before.

- **How the choice travels.** The app saves it in the daemon's runtime directory and the daemon reads it
  each time it starts a host (`mac-terminal-host-identity.ts`), then passes `--own-terminal-identity`.
  An argument or variable given to the daemon would go stale, because daemons outlive the app. A missing
  or unreadable choice means off.
- **A running host never changes.** Handovers and updates keep the host and its mode. A change applies to
  the next host, so the setting offers a terminal restart; quitting Orca keeps a host that has terminals.

- **Same identity.** macOS then judges terminals by the host's signature, so it is signed with the app's
  identifier, the app's privacy entitlements and its executable UUID. It sits in the helper's
  `Contents/MacOS`, so prompts use the helper's name and usage descriptions and no second bundle can
  register with LaunchServices. `verifyMacTerminalHost` fails the build when any of this drifts.
- **Failure leaves the old behaviour.** The call it uses, `responsibility_spawnattrs_setdisclaim`, is
  private. The host stays under the daemon when that call is missing or fails, or when the process
  answering for it has another identifier or team, as in unsigned builds and the fork fallback.
- **Why not a launchd job of its own.** That uses only public API, but it can stop half way: a job that
  is registered and not running, or two hosts racing for one endpoint.
- Terminals under a host from before this change keep the old behaviour until that host exits.

## macOS floor

The helper's Node declares `LC_BUILD_VERSION minos 13.5`, which is also the helper's
`LSMinimumSystemVersion` and `NODE_RUNTIME_DARWIN_MINIMUM_OS`. Packaging fails if a Node pin bump
changes it. Below 13.5 the launcher returns before copying and the fork runs, so those Macs keep the
pre-#25848 behaviour. Orca itself needs macOS 13.4, so only 13.4.x Macs take that path.

## First launch

macOS takes about 1 s the first time a binary runs from a new path, so the first daemon of each
build starts that much slower; later daemons reuse the copy and pay nothing. During that first exec
the daemon's `/usr/bin/login` preflight can time out, and that one shell is spawned directly.

## Security

The helper is a signed "run any JS as Orca" binary: it honours `NODE_OPTIONS` and any script path,
and Electron's fuses do not apply to it. Orca's own binary already allows the same, because its
RunAsNode fuse is enabled, so the helper adds no new exposure.

## Fallback states

`launchMacDaemonFromStableBundle` returns null, and the launcher forks, only when no job from the
attempt can still claim the endpoint. It logs one `[daemon] macOS terminal host fallback reason=<…>`
line with `MacStableLaunchFallbackReason`: `prepare-failed` (helper, copy, signature or job file),
`deadline`, `bootstrap-refused` (launchd refused the job and it is absent), `exited-before-ready`
(the job stopped before answering), or `endpoint-taken` (another daemon owns the endpoint, which
the fork path then adopts normally). After `bootstrap-refused` or `exited-before-ready` the copy is
deleted if unused, so the next launch re-copies it. A timed-out bootstrap, or a job still running or
unreadable, throws: forking beside it could split the endpoint.

The stable attempt must hand off by `MAC_STABLE_LAUNCH_HANDOFF_MS` after the launch starts, so the
fork's own readiness wait and adapter install still fit the 60 s startup PTY gate. Preparation
shares one abort signal that ends early enough for bootstrap and the job's readiness wait to fit
too. A fallback after the handoff deadline throws instead of forking a daemon that would arrive
after the app has moved to local PTYs.

## Cleanup rule

After publishing or reusing the current copy, each launch starts one background collection (one at
a time per process). It deletes every other entry under `daemon-host/macos/`, older copies and
crashed staging dirs, once `lsof +D` over it reports no process. `lsof +D` exits 1 even when it
lists users, so only empty stdout counts as unused; any timeout, stderr, truncated output or other
exit code keeps the copy. Nothing else can run a non-current copy: only this app launches daemons,
and only from the current copy. Staging dirs named with this process's pid are skipped, since they
may still be copying.

## LaunchServices and Spotlight

The helper declares no links, documents or types, has a lower `CFBundleVersion` than the app and
`LSUIElement`, and was not registered in the signed spike, nested or copied. Copies sit in a
`.noindex` folder, which Spotlight skips, and Orca never registers them. Starting the daemon through
launchd leaves no record, but another process running the copy's executable directly can make
macOS register it, so retirement runs `lsregister -u` on the bundle before deleting it.
Retirement recognizes both `Orca Agents.app` and the legacy `Orca Terminal Host.app` inside unused
copies, so changing the current bundle name does not leave old LaunchServices registrations behind.

Do not register copies explicitly (`lsregister -f` or `LSRegisterURL`).

## Executable UUID

Terminal processes' responsible process is the terminal host, or the helper that started it, and macOS Local Network privacy maps a
responsible process to an app by its main executable's `LC_UUID` (TN3179). Stock Node's UUID is
shared by every install of that Node build, so with it Orca's terminals and any other program on
that Node shared Local Network decisions in both directions, and LAN access was blocked while System
Settings showed Orca allowed (#21988).

Local Network also caches one UUID per bundle id, and the helper shares `com.stablyai.orca` with
the app. A helper UUID of its own keeps replacing the app's cached UUID and back: in testing it
flip-flopped, blocked some terminal and app connections, and prompted again after an update. So
packaging gives both exactly the main executable's UUID per CPU type (#41676: derived from
the app id, the app's executable name and the CPU type), stable across releases.
`verifyMacTerminalHost` and the release check fail if it drifts. The designated requirement is
unchanged, so file-access grants are unaffected.

## Rollback

To turn this off, make `launchMacDaemonFromStableBundle` (`macos-daemon-launchd.ts`) return `null`
right after its platform checks: every launch then takes the fork path. Copy-launched daemons that
are still running are adopted as usual. Copies are only deleted by the collection, so keep it running
there (`retireOtherMacDaemonCopies(root, '')`) until no copy-launched daemon can remain; each copy
keeps about 124 MiB.

## Existing sessions and status

RPC and signal shutdown share a five-second process-exit deadline, armed before terminal teardown.
A stalled teardown must not leave the endpoint retired while the launchd job stays alive forever.

An explicit, untargeted Restart also recovers signed-helper jobs left by older builds after they
retired their PID record and endpoint but failed to exit. Recovery uses exact launchd labels and
arguments for this profile, ignores newer protocols, and preserves live or unreadable endpoints
and services still publishing a PID record. It verifies descendant exits before killing the old
root and releasing its label. A failed recovery is logged without blocking the current daemon's
restart. A launch runs the same recovery only for the current protocol's label, and only once that
label still blocks bootstrap after the retirement wait (#29361); otherwise the label refused every
new terminal until a manual Restart. Node/SSH hosts do not perform GUI-service recovery.

Running old daemons keep their terminals; settings reports app and terminal-host Full Disk Access
separately, and a denied terminal is recovered by closing it or restarting the daemon. The packaging
hook also gives the main bundle and every Helper the Desktop, Documents and Downloads descriptions,
because the fork fallback still hosts terminals in `Orca Helper`.
