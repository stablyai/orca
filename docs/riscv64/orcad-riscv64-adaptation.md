# Orca managed server (orcad) on riscv64 Linux — install-path map and adaptation design

- Tree: `stablyai/orca` worktree at `9aaae64ca` (branch `HougeLangley/riscv64-research`, tracks `main`).
  Desktop baseline the user runs: tag `v1.4.324`. Every path below is relative to the repo root; `file:line` refers to this tree.
  **Update (implemented, see §9):** the patch set is applied on this branch (PR stablyai/orca#91125, draft); the cross
  toolchain is Debian/Ubuntu `gcc-riscv64-linux-gnu`, not zig, and the K3 run exposed a V8 JIT crash in the pinned
  unofficial riscv64 Node.
- Reference host: SpacemiT K3, Ubuntu 26.04 riscv64, glibc 2.43, self-built Node 24.22.3 at
  `/opt/node-v24.22.3-linux-riscv64-built`, rustc 1.93, gcc 15.2, cmake, node-gyp.
- Node pin in this tree: `NODE_RUNTIME_PIN.version = '24.22.3'` for every target, with `linux-riscv64-glibc` pinned
  per target to `24.24.0` (`src/shared/node-runtime/node-runtime-pin.ts`; see §9.1 for why).

## 0. Summary

**Nothing on the host can make today's desktop install orcad on a riscv64 SSH target.** Every gate lives in desktop-side
code, and the first one fires before any install step runs:

| #   | Gate                                  | Where                                                                                                                                                                                                                                                                                                                                    | What happens for `riscv64`                                                                                                                                                              |
| --- | ------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | `uname -sm` → platform                | `src/main/ssh/remote-host/ssh-remote-platform.ts:9-38`, `ssh-remote-platform-detection.ts:51-78`, `src/main/managed-server/install/orcad-remote-context.ts:97-104`                                                                                                                                                                       | `parseUnameToRelayPlatform('Linux','riscv64')` → `null` → `detectRemoteHostPlatform` → `null` → `OrcadHostUnsupportedError("Orca's server doesn't support this SSH host's platform.")`. |
| 2   | Runtime pin table                     | `node-runtime-pin.ts:4-13` (`SERVER_TARGETS`), `:77-134` (`NODE_RUNTIME_ASSETS`)                                                                                                                                                                                                                                                         | No `linux-riscv64-glibc`; `pinnedNodeRuntimeAsset()` → `undefined`.                                                                                                                     |
| 3   | Packaged template + artifact manifest | `src/main/orcad/artifact-slots/orcad-template-sources.ts:33-40`; `src/shared/remote-runtime/orcad-distribution/orcad-artifacts.ts:154-163`                                                                                                                                                                                               | `Packaged orcad template does not support linux-riscv64-glibc`; `orcadRipgrepArtifact` throws "ships no ripgrep".                                                                       |
| 4   | Content-addressed Node store          | `src/main/managed-server/install/orcad-remote-node-runtime-commands.ts:37-53, 82-104`; `orcad-remote-node-runtime.ts:122-133`                                                                                                                                                                                                            | Store dir is `node-<pin.executableSha256>` and the probe hashes `bin/node` against the pin; a riscv64 Node can never match an x64 pin, and SSH has no override.                         |
| 5   | Build pipeline arch tables            | `config/scripts/native-build/native-binary-format.mjs:11`; `linux/verify-linux-glibc-floor.cjs:142-143,169`; `posix/build-provider-exec.mjs:47`; `rust-binary-build.mjs:24-33`; `orcad-distribution/prebuilds/build-orcad-prebuilds.mjs:57-66`; `server-bundle/orcad-watcher-package.mjs:24-37`; `server-bundle/build-orcad.mjs:232-244` | No `@parcel/watcher-linux-riscv64` prebuilt, no `@vscode/ripgrep-universal` riscv64 bin, ELF verifier rejects `riscv64`, provider-exec target regex rejects it, slot matrix omits it.   |

Fix locus: **the desktop (client) must be built from a patched tree.** A patched desktop materializes and uploads a
riscv64-correct slot, so there is nothing to "un-clobber" on the host; pre-seeding the host's Node store is only an
optimization. An unpatched desktop can never reach the host (gate 1); if it could (e.g. a spoofed `uname`), it would
overwrite natives with x64 bytes on every version change (§2).

Node runtime: `unofficial-builds.nodejs.org` **does publish `node-v24.22.3-linux-riscv64.tar.gz`** (SHASUMS256.txt dated
2026-11-12), so upstream can pin it exactly like the existing `linux-arm64-musl` entry (§3.1). To use the K3's
self-built Node instead, pin _its_ hashes instead (§3.2).

## 1. First-connect install path (SSH)

### 1.1 Entry point and order of operations

`createManagedOrcadEnvironment` — `src/main/managed-server/lifecycle/orcad-runtime-deployment.ts:58-198`:

1. Connect (`:108`), then `resolveOrcadRemoteContext(claimed, connection, …)` (`:110`) → platform, home, libc, runtime
   target, activation record (§1.2–1.3, §1.6).
2. `recoverInterruptedOrcadActivation` (`:116-123`).
3. If an environment is already registered for this SSH target → `already-current` (`:124-136`); no install.
4. `materializeOrcadArtifact(context.serverTarget)` (`:137-139`) → assemble the local slot from the packaged template (§1.4).
5. `readLocalFullVersion(localOrcadDir)` (`:141`) → `.version` = `0.1.0+<12 hex>`.
6. `adoptRunningOrcadVersion` (`:142-149`): if the running incumbent already is that version, skip deploy entirely.
7. `deployOwnOrcad` (`:150-159`, `:206-255`) → `deployOrcadForHost` (`lifecycle/orcad-bun-deploy.ts:53`) → `deployOrcad`.
8. `deployOrcad` — `install/orcad-remote-deploy.ts:101-172`: resolve target (`:105-109`), runtime cache root
   `<userData>/orcad-artifacts` (`:110-111`), `remoteDir = ~/.orca-remote/orcad-<fullVersion>` (`:123-124`),
   fence checks (`:143-151`), **`installOrcadBundle` (`:153`)**, then **`activateInstalledOrcad` under the activation
   lock** (`:158-168`).
9. Back in `createManagedOrcadEnvironment`: readiness reprobe, tunnel, register the environment (`:164-190`), version GC (`:246-252`).

### 1.2 Platform / arch detection

- Probe: `UNAME_PLATFORM_PROBE_COMMAND = printf '\n%s ' '__ORCA_REMOTE_PLATFORM__'; uname -sm`
  (`src/main/ssh/remote-host/ssh-remote-platform-detection.ts:43`), executed by `detectUnamePlatform` (`:150-164`).
- Parse: `parseRemotePlatformOutput` (`:189-212`) requires the marker line, then `parseUnameToRelayPlatform(os, arch)`
  (`ssh-remote-platform.ts:9-38`): `os` ∈ {linux, darwin, windows|win32|mingw*|msys*} (`:14-25`); `arch` ∈
  {x86_64, amd64, x64} → `x64`, {aarch64, arm64} → `arm64` (`:27-32`); **anything else → `null` (`:34-36`)** → outcome
  `{kind:'unsupported', uname:'Linux riscv64'}` (`:207-211`).
- `detectRemoteHostPlatform` (`:51-78`): on `unsupported` it still tries a PowerShell probe (`detectWindowsPlatform`,
  `:166-187`), which fails with a non-transport error on Linux; the condition at `:68` is true → `console.warn('[ssh-relay]
  Remote reported an unsupported platform: Linux riscv64')` → **returns `null`** (`:68-72`).
- `resolveOrcadRemoteContext` (`install/orcad-remote-context.ts:76-163`): `host = detectedHost ?? detectRemoteHostPlatform(…)`
  (`:97`); `!host` → throws `OrcadHostUnsupportedError` with "Orca's server doesn't support this SSH host's platform."
  (`:98-104`; WSL variant text at `:101`). **Gate 1.**
- Types: `RelayPlatform` is a 6-member union (`ssh-remote-platform.ts:1-7`), `RemoteArchitecture = 'x64' | 'arm64'`
  (`:46`), `PLATFORM_INFO: Record<RelayPlatform, RemoteHostPlatform>` (`:61-116`). Downstream code composes
  `${host.os}-${host.arch}` and indexes by `relayPlatform`, so adding an arch means extending all three.
- The WSL path folds the same probe into `WSL_HOST_FACTS_COMMAND` (`src/main/wsl/orcad/wsl-orcad-held-context.ts:31`) and
  feeds `remoteHostPlatformFromUnameProbe` (`:46-49`) — same parser, same refusal.
- The legacy relay install path (`src/main/ssh/legacy-relay/`) keys off the same `RelayPlatform` and ships relay binaries
  only for x64/arm64; the managed orcad flow does not use it.

### 1.3 Runtime target (`linux-<arch>-<libc>`)

- `resolveOrcadRuntimeTarget` (`lifecycle/orcad-runtime-target.ts:15-28`) → `resolveOrcadDeploymentTargetFacts`
  (`install/orcad-deployment-target.ts:20-38`): non-Linux → `${os}-${arch}`; Linux → `probeLinuxLibc`
  (`src/main/node-runtime/linux-libc-probe.ts:57-72`) → `linux-${arch}-${libc}`. First probe `LC_ALL=C ldd --version`
  (`:41`); the later fallbacks enumerate only x86_64/aarch64 loader and libc paths (`:47-51`), harmless on Ubuntu where
  `ldd --version` answers. On the K3 the target string is `linux-riscv64-glibc`, glibc `{2,43}`.
- `pinnedRuntimeTargetForHost` (`install/pinned-runtime-host-target.ts:37-49`): glibc ≥ 2.28 (`PINNED_NODE_GLIBC_FLOOR`,
  `:12-13`) → returns the target unchanged; below the floor → compat table (`linux-x64-glibc217` only, `:22-28`) or
  `null` → `OrcadHostGlibcUnsupportedError` (`lifecycle/orcad-runtime-target.ts:9-13, 22-26`).
- The target string is **not validated** against `SERVER_TARGETS` here. First validation is `isNodeRuntimeTarget` in
  `readOrcadBundleTarget` (`orcad-deployment-target.ts:41-48`) or — on the default path — a `pinnedNodeRuntimeAsset(target)`
  lookup that returns `undefined` and throws a `TypeError` on `.executableSha256` (first at `orcad-remote-install.ts:67`
  or `orcad-remote-install-cached-probe.ts:40` → `nodeRuntimeStoreDir`). **Gate 2.**
- `rememberSshHostPlatform(target.id, host, serverTarget)` (`orcad-remote-context.ts:137`) memoizes both for the next connect.

### 1.4 What is bundled in the desktop vs downloaded

- **Bundled**: the complete slot — JS bundle (`orcad.js`, `orcad-boot.js`, `orcad-server.js`, `daemon-entry.js`, every
  `*-worker-entry.js`, `out/cli/*`), `node_modules/node-pty` JS + natives, `@parcel/watcher` wrapper + `watcher.node`,
  `emojibase-data`, `ripgrep/<os>-<arch>/rg` + licenses, `bin/orca-provider-exec`, `bin/orca-terminal-host`,
  `bin/orca-worktree-cow-clone`, `computer-use-linux/runtime.py`, `resources/plugins/*`, `native-chat-visuals/*`,
  `out/mobile-web/*`, `.server-target`, `.runtime-node`. The manifest is `ORCAD_ARTIFACTS` + per-target additions
  (`orcad-artifacts.ts:278-350`, `:361-384`). It ships as the **orcad template** under `<Resources>/orcad-template/`
  (`config/scripts/orcad-distribution/template/packaged-orcad-template.cjs:1-2, 35-44`): common files at the root,
  per-target files under `targets/<target>/` (`orcad-artifacts.ts:392-404`), described by `orcad-template.json`
  (schema 3 dev / 5 packaged with `packagedCommonPaths`, `orcad-template-manifest.ts:26-82`). Targets =
  `ORCAD_TEMPLATE_TARGETS = SERVER_TARGETS` (`node-runtime-pin.ts:30`) + optional compat `linux-x64-glibc217`
  (`build-orcad-template.mjs:305-315`).
- `materializeOrcadArtifact(target)` (`src/main/orcad/artifact-slots/orcad-artifact-materializer.ts:69-93`) assembles a
  verified slot into `<userData>/orcad-artifacts/<target>/<slot>` (`:95-221`): every file's sha256 must equal the manifest
  (`orcad-template-sources.ts:86-133`), `.server-target` must equal the target and `.runtime-node` must equal
  `pinnedNodeRuntimeAsset(target).executableSha256` (`:245-269`). Template lookup order: `ORCA_ORCAD_TEMPLATE_PATH`,
  `<resourcesPath>/orcad-template`, `<appPath>/out/orcad-template`, `<appPath>/resources/orcad-template` (`:271-285`).
  Missing target → `OrcadHostUnsupportedError("Packaged orcad template does not support <target>")`
  (`orcad-template-sources.ts:33-40`). Unknown ripgrep platform → `orcadRipgrepArtifact` throws (`orcad-artifacts.ts:154-163`). **Gate 3.**
  No network in this step.
- **Downloaded**: only the Node archive, and only when the host store lacks it (§1.5). Desktop:
  `materializeNodeRuntimeArchive(target, cacheRoot)` (`src/main/node-runtime/pinned-runtime-materializer.ts:266-274`) →
  `materializeVerifiedRuntimeArchive` (`:59-102`): cache `<cacheRoot>/node/archives/<archive>` (`:276-282`) is a hit only
  if its sha256 equals `archiveSha256`; otherwise download from `nodejs.org/dist` (official) or
  `unofficial-builds.nodejs.org/download/release` (`node-runtime-pin.ts:177-188`). `NODEJS_ORG_MIRROR` / Settings › Node.js
  download mirror applies to official assets only (`withNodeDistMirror`, `:224-260`). The verified archive is hard-linked
  into an upload dir and SFTP'd to a host stage (`remote-node-runtime-host-download.ts:233-240`).
- Host-side fallback when the desktop cannot download: `hostDownloadNodeRuntimeCommand`
  (`remote-node-runtime-host-download.ts:48-108`) runs `curl`/`wget` **on the host** against the same URL(s), verifies
  `archiveSha256` on the host (`:98`), 840 s shared budget. Unofficial assets have exactly one source (`:62-72`).

### 1.5 Node runtime store — how `runtimes/node-<sha256>` is derived

- Layout on the host: `~/.orca-remote/runtimes/node-<sha256>/bin/node` + `.verified`
  (`orcad-artifacts.ts:46-67`; `orcad-remote-node-runtime-commands.ts:37-62`; marker `orcad-remote-node-runtime-report.ts:10`).
- `<sha256>` = `expectedExecutableSha256 ?? pinnedNodeRuntimeAsset(target).executableSha256`
  (`orcad-remote-node-runtime-commands.ts:46`) — the **sha256 of the `bin/node` executable inside the pinned archive**,
  not the archive hash and not a version string. For SSH `expectedNodeSha256` is never set: `installOrcadBundle` only
  computes `localNodeDigest` when `options.conn.cleanupTransport` exists (local/WSL) (`orcad-remote-install.ts:65-68`),
  and `ensureRemoteOrcadNodeRuntime` throws "Promoting bundled Node requires a local executable, SHA-256 and version."
  otherwise (`orcad-remote-node-runtime.ts:122-133`).
- The slot references the store through `.runtime-node` (written at build time from the same table,
  `build-orcad.mjs:209-212`) → `orcadNodeRuntimeRelativePath` = `../runtimes/node-<sha>/bin/node`
  (`orcad-artifacts.ts:59-67`). The launcher's `BUILD.runtimes[target] = { sha256, path }` is generated from the same table
  (`orcad-entry-build.mjs:337-348`). The runtime enters the slot's full version only via that marker string
  (`orcad-artifact-version.mjs:12-42`).
- `ensureRemoteOrcadNodeRuntime` (`orcad-remote-node-runtime.ts:96-257`):
  1. `probeRemoteNodeRuntimeCommand` (`orcad-remote-node-runtime-commands.ts:82-104`):
     `[ -f .verified ] && [ -x bin/node ] && [ "$(sha256sum bin/node)" = <sha> ]` → `ORCA_NODE_RUNTIME_READY` → return
     `{ transfer: 'cached' }` (`:161-163`).
  2. Else noexec probe on the store parent (`createExecProbedStageCommand`, `:69-80`), obtain the archive (§1.4), then under
     the store lock `recheckAndPromoteRemoteNodeRuntimeCommand` (`:184-199`) → `promoteRemoteNodeRuntimeCommand`
     (`:133-181`): `tar -xzf <archive> <archiveStem>/bin/node`, verify sha256 (`:168`), `chmod 755`, **self-test
     `node --version` must print exactly `v${NODE_RUNTIME_PIN.version}`** (`:171-174`), `mv` into place, write `.verified`.
  3. Failure classes: `RemoteNodeRuntimeSelfTestError` (e.g. `Exec format error` for a foreign arch), missing shared
     library, noexec store, security-modified (`orcad-remote-node-runtime-report.ts:15-53, 95-140`).
- Store GC never removes the pinned hash: `nodeRuntimeStorePins(target)` (`pinned-runtime-host-target.ts:52-61`) feeds
  `pruneManagedOrcadVersions` (`lifecycle/orcad-managed-version-gc.ts:47`).

### 1.6 Slot install transaction — what is uploaded and the reuse rules

`installOrcadBundle` (`install/orcad-remote-install.ts:45-309`):

1. **Cached-slot probe** (`:58-63` → `orcad-remote-stage-reuse.ts:61-84`): one exec (`cachedOrcadSlotProbeCommand`,
   `orcad-remote-install-cached-probe.ts:33-59`) = Node store probe (§1.5) + slot completeness probe
   (`probeRemoteInstallCompleteCommand`, `remote-install-completeness-command.ts:57-74`): `cd <slot> && test -f <each
   required file> … && echo OK`. **Existence only — slot file contents are never hashed.** Required files =
   `ORCAD_INSTALL_MODEL.requiredArtifacts(host, target)` = `orcadArtifactFilenames(target, [])`
   (`remote-install-model.ts:42-51`) + `.install-complete` (`orcad-artifacts.ts:357-358`). Outcomes: `reused` (complete +
   runtime ready), `sweep-only`, `install-slot` (complete, runtime missing), `install-both`, `unknown` (Windows,
   standalone, or unreadable answer). `reused` → return without uploading anything.
2. Node ensured before the lock when missing (`:87-92`).
3. Install lock `.install-lock` (flock, token-owned) on the slot dir (`:155-167`; `remote-install-lock*.ts`), then a
   sibling-may-have-finished re-check under the lock (`:197-214`).
4. **Publish** (`:237-255` → `orcad-remote-stage-install.ts:183-264`): `prepareRemoteStageCommand` creates
   `.stage-<token>/`; on Linux (and not private-payload/packed) the same exec appends `listNewestOtherSlotStatement`
   (`orcad-remote-unchanged-files.ts:41-53`) → name + per-file sizes of the newest _other_ complete `orcad-*` slot.
   If one exists, `uploadReusingInstalledSlot` (`:181-239`): bundle files whose **size** matches the sibling's are copied
   on the host into the stage (`cp --parents`) and sha256'd (`copyAndHashCommand`, `:80-95`); all other files are
   uploaded; any copy whose hash differs is uploaded afterwards (`:234-237`). Otherwise the whole slot is uploaded
   (`uploadRemoteInstallDirectory` / `uploadPackedOrcadSlot`). `uploadReusingInstalledSlot` falls back to a full upload
   on any doubt (`:198-209`).
5. `finalizeStagedPayload` (`:134-181`): `chmod 755` on every `isOrcadExecutableArtifact` file
   (`orcad-install-artifacts.ts:125-158`; list `orcad-artifacts.ts:29-32`), write `.version`, re-run the existence probe.
6. `promoteStagedRemoteInstallCommand` → atomic `mv` stage → slot, writes `.install-complete`, keeps `.prev-*` rollback
   copies (`orcad-remote-stage-commands.ts`).
7. Lock release / abandoned-lock bookkeeping (`:286-308`).

Host files outside the slot:

- `~/.orca-remote/orcad-machine.json` (`{ schemaVersion: 1, machineKey }`, `host-state/orcad-machine-home.ts:20-22`) is
  written by the machine-home claim during `resolveOrcadMachineHome` (`orcad-remote-context.ts:166-226`; probe
  `orcad-machine-home.ts:92-119`, decision `:255-291`, claim executed by `orcad-remote-context.ts:201-205` via
  `orcadMachineClaimCommand`). With `/etc/machine-id` present and `$HOME` on a
  local filesystem the first connect claims the login home; shared/NFS homes get `hosts/<key>/` + `~/.orca-<key8>/`.
- `~/.orca-remote/orcad-active.json` (`activation/orcad-activation-record-store.ts:29`) is written only by
  `activateInstalledOrcad` after the candidate proved ready (`activation/orcad-installed-activation.ts:331-336`),
  shape `activation/orcad-activation-record.ts:23-38`, fields `active`, `previous`, `activatedAt`, `snapshot`,
  `activeAppVersion` (`:168-196`). `activeAppVersion` is the desktop's version (`orcad-runtime-deployment.ts:212, 220`).

### 1.7 Activation

`activateInstalledOrcad` (`activation/orcad-installed-activation.ts:66-337`): plan (`orcad-update-plan.ts:85-293`;
`noop` when `record.active === fullVersion`, `:94-99`), host-version admission (`orcad-host-version-admission.ts:7-21`
refuses a downgrade when the host's `activeAppVersion` is newer), candidate identity (`computeLocalOrcadBuildHash` =
sha256 of `orcad.js` truncated to 16 hex, `install/orcad-local-build-hash.ts:5-7`), **candidate preflight**
(`install/orcad-remote-preflight.ts:73-109`): runs `<runtime> orcad.js --orcad-profile-state-preflight <nonce>` on the
host (`:41-70`), expecting `runtime:'node'`, `runtimeVersion:'24.22.3'` (`orcad-node-runtime-identity.ts:5-8`,
`orcad-profile-preflight.ts:56-77`) and `artifactVersion === fullVersion`. This is where a wrong-arch native bites:
`preflightOrcadNativeRuntime` (`src/main/orcad/native-runtime/orcad-runtime-native-preflight.ts:29-105`) spawns a PTY
(`orca-terminal-host` or node-pty) and subscribes the watcher; `checkNodePtyPrecondition` → `blocked` →
`process.exit(ORCAD_EXIT_CONFIGURATION)` (`orcad-native-preflight.ts:77-83`). Then: incumbent identity + fenced stop
(`:130-248`), state snapshot (`:256-272`), **launch** `launchAndJudgeOrcadSlot` (`:274-281`) →
`orcadLaunchCommand` (`install/orcad-remote-launch.ts:87-162`): `selectOrcadSlotRuntimeCommand` reads `.runtime-node` →
`../runtimes/node-<sha>/bin/node` (`install/orcad-remote-runtime.ts:35-56, 63-87`), flags
`--disable-wasm-trap-handler --wasm-max-mem-pages=1024` (`:60`), `exec nohup "$orcad_runtime" … orcad.js --json --bind
… --port …` (`:151-152`), readiness JSON in `.orcad-readiness`, PID/boot markers, then the record write (`:331-336`).

### 1.8 When `orcad-active.json` already has `active` == the desktop's bundled version

- Version compared: the desktop's `.version` of the materialized slot (`readLocalFullVersion`,
  `remote-versioned-install.ts:43-62`) vs `record.active`.
- Install: the cached-slot probe (§1.6 step 1) returns `reused` when the Node store hash matches **and** every required
  file exists → **nothing is uploaded and no slot file is checksummed** (`orcad-remote-install.ts:61-63`). If the runtime is
  missing → `install-slot`: Node is installed, the under-lock completeness re-check finds the slot complete → `reused`
  (`:102-115, 197-214`), still no slot upload. Natives are never re-uploaded for a same-version slot.
- Activation: `planOrcadUpdate` → `noop` → `already-active` (`orcad-installed-activation.ts:89-92`) → `wakeAlreadyActiveOrcad`
  (`orcad-runtime-deployment.ts:236-238`, `lifecycle/orcad-already-active-wake.ts:8-31`) relaunches only on proven exit.
  No `orcad-active.json` rewrite. Even earlier, `adoptRunningOrcadVersion` can skip the deploy altogether when the running
  server already reports that version (`orcad-runtime-deployment.ts:142-149`).
- Consequence for riscv64: a pre-populated riscv64 slot is accepted **only if** `runtimes/node-<X>/bin/node` hashes to
  the pin's `executableSha256` for `linux-riscv64-glibc`. With an unpatched desktop the pin is x64's, so this cannot
  hold → the installer tries to install x64 Node → self-test `Exec format error` → `RemoteNodeRuntimeSelfTestError`
  before any slot reuse is considered. (Gate 1 fires before this in practice.)

### 1.9 Knobs that affect reuse / skipping

| Knob                                                                       | Where                                                                                                                 | Effect for SSH riscv64                                                                                                  |
| -------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `ORCA_ORCAD_TEMPLATE_PATH`                                                 | `orcad-artifact-materializer.ts:273`                                                                                  | Swaps the template directory. Still verified file-by-file and against the pin (`:245-269`). Does not bypass code gates. |
| `NODEJS_ORG_MIRROR` / Settings mirror                                      | `node-dist-mirror-setting.ts`, `pinned-runtime-materializer.ts:224-260`, `remote-node-runtime-host-download.ts:63-72` | Mirror for **official** assets only; a riscv64 pin would be `unofficial` → ignored.                                     |
| Offline archive cache `<userData>/orcad-artifacts/node/archives/<archive>` | `pinned-runtime-materializer.ts:276-282`; `orcad-node-runtime-install-options.ts:40`                                  | Pre-place a hash-matching archive to skip the download. Works for any pin, including a self-built riscv64 tarball.      |
| Host store `runtimes/node-<sha>/bin/node` + `.verified`                    | `orcad-remote-node-runtime-commands.ts:82-104`                                                                        | Pre-seed → `cached`, no archive transfer. Must hash to the pin.                                                         |
| `.install-complete` + required files present                               | `remote-install-completeness-command.ts:57-74`                                                                        | A complete same-version slot is reused as-is.                                                                           |
| `orcad-active.json.active == .version`                                     | `orcad-update-plan.ts:94-99`                                                                                          | Skips the activation restart; wake only.                                                                                |
| `expectedNodeSha256` / `bundledNodeExecutablePath`                         | `orcad-remote-node-runtime.ts:122-133`; used by the self-update path `orcad-remote-updater-staging.ts:110-113`        | **Local/WSL/host-self-update only**; SSH throws. Not an escape hatch.                                                   |
| `replaceInstalled`                                                         | `orcad-remote-stage-reuse.ts:36-37`                                                                                   | Forces re-upload over a complete slot (caller proves the server is stopped). Not set by SSH connect.                    |
| `recordedNodeRuntimeProbe`                                                 | `orcad-remote-install.ts:83-85`                                                                                       | WSL-only stat-signature trust; SSH always hashes.                                                                       |
| `ORCA_USE_RUST_PTY_HOST=0`, `ORCA_TERMINAL_HOST_BIN`                       | `src/main/pty/rust-pty-host/rust-pty-binary-path.ts:41, 96-101`                                                       | Runtime PTY backend selection on the host (not install-time).                                                           |
| `ORCA_ORCAD_PREBUILDS_DIR`                                                 | `src/main/orcad/native-runtime/node-pty-prebuilt-slot.ts:65-71`                                                       | Desktop dev fallback for node-pty prebuilds; orcad slots already carry `pty.node`.                                      |

**No env var, setting or marker makes the SSH installer skip native files or accept a Node that is not the pin.** The pin
table is the single source of truth.

## 2. Upgrade path

Two independent mechanisms.

### 2.1 Desktop-driven (every connect; the SSH managed path)

- The desktop's _current_ template decides the version: `fullVersion = readLocalFullVersion(materializeOrcadArtifact(target))`
  (`orcad-remote-deploy.ts:105-124`). A new desktop build with changed bytes gets a new `0.1.0+<hash>` and installs a **new,
  immutable directory** `~/.orca-remote/orcad-<fullVersion>/` (`remote-versioned-install.ts:1`); the active directory is
  never written into.
- Restart decision: `planOrcadUpdate` (`orcad-update-plan.ts:85-293`) — `noop` if `active === candidate`; deferrals for
  in-process terminals, unattachable daemon protocols, running/uncounted chats; otherwise proceed (the daemon is preserved
  across the restart when live terminals exist, `:253-284`). Downgrade refusal by `activeAppVersion`
  (`orcad-host-version-admission.ts:7-21`).
- Files (re)written in the **new** slot: every file in `orcadArtifactFilenames(target)` — JS, `node-pty` natives
  (`pty.node`, `journal-file-lock`), `watcher.node`, `bin/orca-terminal-host`, `bin/orca-provider-exec`,
  `bin/orca-worktree-cow-clone`, `rg`, `.server-target`, `.runtime-node` — then `.version` and `.install-complete`
  (`orcad-artifacts.ts:361-384, 353, 357-358`). **Natives are included**, but byte-identical files are copied on the host
  from the newest sibling slot rather than uploaded (§1.6 step 4). Native bytes change only when the native build changes.
- Old slot stays as `previous` (rollback target; `orcad-activation-record.ts:188-189`) and is GC'd later by
  `pruneManagedOrcadVersions` → `gcOldOrcadVersions` (`orcad-managed-version-gc.ts:33-47`, `install/orcad-remote-gc.ts`),
  which pins the active/previous/daemon-version directories and the Node store hashes.
- For riscv64 with a patched desktop: the template's riscv64 natives are uploaded once; on later upgrades same-size,
  same-hash natives are host-copied. With an unpatched desktop (hypothetically past gate 1): the x64 template's natives
  land in every new slot — size mismatch → upload; same size but different hash → host copy fails verification → upload
  (`orcad-remote-unchanged-files.ts:233-237`) — and the candidate preflight fails on `orca-terminal-host`/`pty.node`
  (§1.7) → `installed-not-activated`, incumbent keeps serving.

### 2.2 Host-driven self-update (`orca serve` / supervised installs only)

`configureOrcadRemoteUpdaterForLaunch` (`src/main/orcad/updates/orcad-remote-updater-eligibility.ts:181-215`) requires
`orcadRemoteUpdaterLaunchArch` → `asLinuxServerArch` returns **`x64` only** (`:37-43`; arm64 is explicitly gated off) →
riscv64 is `null` → `manual-service-update-required` (`:188-196`). Managed SSH launches are excluded anyway
(`launch.managed` → null, `:175-177`). It downloads `orca-server-linux-<arch>.tar.gz` release assets and validates
`linux-<arch>-glibc` metadata (`orcad-release-archive.ts:201-207`), staging with
`serverTarget = arch === 'arm64' ? 'linux-arm64-glibc' : 'linux-x64-glibc'` (`orcad-remote-updater-staging.ts:69`,
`orcad-remote-updater.ts:66`). Not relevant to the SSH-managed flow; listed for completeness and for §6.

## 3. Launcher (`src/main/orcad/launcher.cjs`) and `BUILD`

- `const BUILD = __ORCAD_LAUNCHER_BUILD__` (`launcher.cjs:11`) is replaced by `buildOrcadLauncher`
  (`config/scripts/orcad-distribution/server-bundle/orcad-entry-build.mjs:337-373`; placeholder `:334`) with
  `{ boot: { filename, sha256 }, channelEnv, configurationExitCode, files: { runtimeMarker, target, version },
  minimumNodeMajor: 24, nodeVersion, runtimes }` (`:349-365`). `runtimes` has one entry per key of
  `NODE_RUNTIME_ASSETS` + `NODE_RUNTIME_COMPAT_ASSETS`: `{ sha256: executableSha256, path: orcadNodeRuntimeRelativePath(target,
  executableSha256) }` (`:338-348`). **Adding a pin entry extends `BUILD.runtimes` automatically; the launcher needs no change.**
- `target` = trimmed content of `<slot>/.server-target` (`launcher.cjs:28`); `executableSha256` = content of `.runtime-node`
  (`:29`). Checks: both present (`:37-42`), `Object.hasOwn(BUILD.runtimes, target)` (`:43-45`), `executableSha256 ===
  pinned.sha256` (`:46-49`), `<slot>/../runtimes/node-<sha>/bin/node` exists (`:50-55`). If target, marker and `.version`
  are all absent → unpackaged dev build → `null` → run in place (`:30-36`). Otherwise, when `process.execPath` is not that
  runtime, `handOff` re-spawns it with the same argv (`:73-115`, `:133-141`); else `loadBoot` (`:117-131`): Node major ≥ 24
  (`:119-123`), sha256(`orcad-boot.js`) === `BUILD.boot.sha256` (`:124-129`), `require(boot)`.
- `src/main/orcad/boot.ts:12-17`: `assertOrcadServerRuntime()` + sha256(`orcad-server.js`) === `ORCAD_SERVER_SHA256` baked into
  boot (`orcad-entry-build.mjs:313-332`). `assertOrcadServerRuntime` (`src/main/orcad/runtime-launch/orcad-bundled-runtime.ts:65-87`):
  Node `24.16+` within 24.x or `26.1+` (`:70-76`; mirrors `docs/development.md:7-9` — the `node:sqlite` NUL-truncation fix);
  for a packaged slot, `process.execPath` must be the bundled runtime (`:79-81`) **and `process.versions.node` must equal
  `NODE_RUNTIME_PIN.version` exactly** (`:82-86`). The host-side launcher command adds the same flags as the desktop
  (`orcad-remote-runtime.ts:60, 82`), and the preflight requires the candidate to report `runtimeVersion:'24.22.3'` (§1.7).

### 3.1 (a) Smallest correct change: add `linux-riscv64-glibc`

Two table edits in `src/shared/node-runtime/node-runtime-pin.ts`:

1. `'linux-riscv64-glibc'` in `SERVER_TARGETS` (`:4-13`).
2. `NODE_RUNTIME_ASSETS['linux-riscv64-glibc']` (`:77-134`) with `source: 'unofficial'`. unofficial-builds publishes the
   archive for the pinned version (verified 2026-12-29 against
   `https://unofficial-builds.nodejs.org/download/release/v24.22.3/SHASUMS256.txt`):

   ```ts
   'linux-riscv64-glibc': {
     source: 'unofficial',
     archive: 'node-v24.22.3-linux-riscv64.tar.gz',
     archiveSha256: 'f4df5216d9710686c07d8cc0c1c5700e2e9974d8050154627b99958569157115',
     executableSha256: '9c8c8df394272c2ad69becb08c1e2028b271cd35b450ed98ca3c67c1fa1c68d0',
     executableSize: 116929464
   }
   ```

   Member path `node-v24.22.3-linux-riscv64/bin/node` (matches `nodeRuntimeExecutablePath`, `:198-202`); ELF
   `UCB RISC-V, RVC, double-float ABI`, interpreter `/lib/ld-linux-riscv64-lp64d.so.1`.

Everything downstream derives from these tables: `BUILD.runtimes`, `ORCAD_TEMPLATE_TARGETS`, the runtime store name,
desktop and host download URLs (`unofficial` → `https://unofficial-builds.nodejs.org/download/release/v24.22.3/…`),
GC pins, the template materializer's marker check. The `@generated` block (`:56-145`) is produced by
`config/scripts/node-runtime/archive-identity/update-node-runtime-pin.mjs --version 24.22.3`, which must learn the riscv64
asset name (it already handles the unofficial `linux-arm64-musl` and `linux-x64-glibc-217` assets).

### 3.2 (b) Host-provided Node 24 of the same minor version

- The store is content-addressed (§1.5), so "host-provided" is possible **only when the pin's `executableSha256` is the
  host binary's hash**. Then the installer accepts a pre-seeded `runtimes/node-<sha>/bin/node` + `.verified` without any
  transfer (`cached`). Two ways to get there:
  1. Pin the self-built binary (`sha256 /opt/node-v24.22.3-linux-riscv64-built/bin/node`, `stat -c %s`) and point
     `archive`/`archiveSha256` at a tarball you build with the exact layout
     `node-v24.22.3-linux-riscv64/bin/node` (`tar czf node-v24.22.3-linux-riscv64.tar.gz -C <staging> node-v24.22.3-linux-riscv64`).
     Because `source` selects a fixed base URL (`:177-188`), either add a new source (e.g. `'orca'` → a self-hosted
     directory) or never exercise the URL: pre-seed the host store and/or drop the tarball into the desktop's offline
     cache `<userData>/orcad-artifacts/node/archives/`.
  2. Keep the unofficial pin (§3.1) and let the desktop download it. Simplest; it is not the K3's patched build.
- A true "use whatever `node` is on PATH" mode would have to relax four invariants — the store probe hash
  (`orcad-remote-node-runtime-commands.ts:92-104`), the promote step's expected hash (it already supports
  `expectedExecutableSha256` and copying a pre-extracted executable via `bundledExecutablePath`, `:149-157`, but the SSH
  guard `orcad-remote-node-runtime.ts:122-133` forbids it), `launcher.cjs:46-55`, and `orcad-bundled-runtime.ts:79-86`
  (execPath equality + exact version) — plus the preflight identity check. Not recommended: it reopens the "host Node could
  be anything" hole the design deliberately closes (`orcad-node-runtime-identity.ts:4`: "the pinned runtime, never a host
  Node"). Recommendation: (a) with a hash override when the self-built runtime is required.
- Version constraints to respect for any runtime: exactly `24.22.3` for packaged slots (`orcad-bundled-runtime.ts:82-86`);
  `24.16.0+` / `26.1.0+` only for unpackaged runs (`docs/development.md:9`); N-API of the slot addons pinned at 8
  (`orcad-prebuild-slot-contents.mjs:20`) while Node 24 reports N-API 10 (`NODE_RUNTIME_PIN.napi`).

## 4. Native resolution at runtime

| Slot path                                                              | Resolver                                                                                                                                                                                                                                                                                                                                                                                                                        | Fallback when missing                                                                                                                                                                                                                                                          |
| ---------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `ripgrep/<os>-<arch>/rg`                                               | `src/main/ripgrep/bundled-ripgrep-path.ts:75-87`: `toBundledRipgrepPlatform(process.platform, process.arch)` (`src/shared/ripgrep/bundled-ripgrep.ts:19-25`; must be in `REMOTE_BUNDLE_PLATFORMS`, `remote-bundle-artifacts.ts:5-12`) → `<installRoot>/ripgrep/<plat>/rg` (`:26-54`; in orcad `getAppPath() = resolveOrcadInstallRoot()` and `isPackaged() = true`, `src/main/orcad/host-runtime/orcad-host-adapters.ts:24-34`) | PATH `rg` only when **not** packaged (`:82-84`) → never in orcad; an unsupported arch yields a non-existent absolute path → `bundledRipgrepUnavailableError` (`:102-106`).                                                                                                     |
| `bin/orca-terminal-host`                                               | `src/main/pty/rust-pty-host/rust-pty-binary-path.ts:35-94`: `ORCA_TERMINAL_HOST_BIN` (absolute) → `<resourcesPath>/bin/` → `<entry script dir>/bin/` … → dev `.build/<plat>-<arch>[-glibc\|-musl]` (`:22-28`); probed with `--version` (`:150-170`)                                                                                                                                                                             | Falls back to node-pty when the Rust host is unavailable (`src/main/orcad/native-runtime/orcad-native-preflight.ts:98-121`); `ORCA_USE_RUST_PTY_HOST=0` disables it. Bun standalone has no fallback.                                                                           |
| `node_modules/node-pty/build/Release/pty.node` (+ `journal-file-lock`) | `src/main/orcad/native-runtime/node-pty-precondition.ts:183-258`: load probe in a child (`buildNodePtyLoadProbeScript`, `:130-152`; search order `build/orca-napi-<os>-<arch>`, `build/Release`, `build/Debug`, `prebuilds/<os>-<arch>`). Slot name `linux-riscv64-glibc` derives from `process.arch` (`native-host-abi.ts:52-82`).                                                                                             | `installPrebuiltSlot` only when `pty.node` is absent, from `<entry dir>/prebuilds/manifest.json` (`node-pty-prebuilt-slot.ts:153-210`; `ORCA_ORCAD_PREBUILDS_DIR`). No source build in orcad. `blocked` → exit `ORCAD_EXIT_CONFIGURATION` (`orcad-native-preflight.ts:77-83`). |
| `node_modules/@parcel/watcher/watcher.node`                            | esbuild wrapper `index.js` requires `./watcher.node` (`build-orcad.mjs:120-147`); forked `parcel-watcher-process-entry.js`; startup preflight subscribes to a temp dir (`orcad-runtime-native-preflight.ts:29-105`)                                                                                                                                                                                                             | None; watcher failure is a startup failure (inotify hint on Linux).                                                                                                                                                                                                            |

`process.arch` / `x64` / `arm64` checks under `src/main/runtime`, `src/main/daemon`, `src/main/orcad`: the daemon and orcad
runtime code is arch-agnostic (`rust-pty-binary-path.ts:22-28`; `node-pty-precondition.ts:139`; `native-host-abi.ts`;
`daemon/endpoint/identity/daemon-process-start-time.ts:21` treats any `*64` as 64-bit). Arch-specific desktop-side code:
`orcad/updates/orcad-remote-updater-eligibility.ts:42`, `orcad-remote-updater-staging.ts:69`, `orcad-remote-updater.ts:66`,
`install/orcad-remote-windows-node.ts:112` (Windows), `ripgrep/bundled-ripgrep-path.ts:77, 97`, WSL prefetch
(`wsl/execution/wsl-pinned-runtime.ts:35`, `wsl-node-runtime-prefetch.ts:35`), and the SSH platform union (§1.2).

## 5. Native build recipes

Corrections to the brief: `orca-terminal-host` is the **only Rust crate** in the slot. `orca-provider-exec`,
`orca-worktree-cow-clone` and `journal-file-lock` are C (`native/provider-exec/provider-exec.c`,
`native/worktree-cow-clone/main.c`, `native/journal-file-lock/main.c`). They come out **static** on the K3 because the
server-floor build switches to `-static` whenever the build host's glibc exceeds 2.28
(`build-worktree-cow-clone.mjs:23-28, 108-109`; `build-journal-file-lock.mjs:72, 124`; `build-provider-exec.mjs:78-91`).

| Artifact                   | Source / version                                                                                                                                                                                                                                                                                                                                                             | Toolchain                                                                                                                                                                                                                                                                                                                                                          | Command                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | Output                                                                                                                                                                                                                                    |
| -------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `orca-terminal-host` 0.2.0 | `native/orca-terminal-host` (edition 2021; serde, serde_json, libc; release profile `opt-level=z`, `lto`, `codegen-units=1`, `strip`, `trim-paths=object`)                                                                                                                                                                                                                   | Rust pinned by `native/rust-toolchain.toml` = **1.101.0** (minimal + clippy). The K3's rustc 1.93 is older: with rustup, `rustup toolchain install 1.101.0` (host triple `riscv64gc-unknown-linux-gnu`) or run with `RUSTUP_TOOLCHAIN=<installed>`; `trim-paths` needs Cargo ≥ 1.81, so 1.93 works if `rust-toolchain.toml` is bypassed (distro cargo ignores it). | `node config/scripts/native-build/build-orca-terminal-host.mjs --glibc-floor=server` (host build when `arch === process.arch`, `rust-binary-build.mjs:252-256`); prebuilds call `buildOrcaTerminalHost(<root>/native/orca-terminal-host/.build/<slot>/orca-terminal-host, process.arch, { glibcFloor: 'server' })` (`build-orcad-prebuilds.mjs:280-291`). Direct: `cd native/orca-terminal-host && cargo build --release --locked` → `target/release/orca-terminal-host`.                                                                       | `native/orca-terminal-host/.build/linux-riscv64-glibc/orca-terminal-host`; prebuild slot file `terminal-host/orca-terminal-host`; slot `bin/orca-terminal-host`. Verified with `verifyNativeBinaryFormat` (needs `ELF_MACHINES.riscv64`). |
| `orca-provider-exec`       | `native/provider-exec/provider-exec.c` (C11)                                                                                                                                                                                                                                                                                                                                 | host `cc` (gcc 15.2 on the K3)                                                                                                                                                                                                                                                                                                                                     | `node config/scripts/native-build/posix/build-provider-exec.mjs --target linux-riscv64-glibc --host-compiler` — target regex at `:47` must accept `riscv64`; flags `-std=c11 -O2 -Wall -Wextra -Werror` + `-fstack-protector-strong -D_FORTIFY_SOURCE=2 -fPIE -pie -Wl,-z,relro,-z,now`, static variant when host glibc > 2.28.                                                                                                                                                                                                                 | `native/provider-exec/.build/linux-riscv64-glibc/orca-provider-exec`; slot file `provider-exec/orca-provider-exec`; slot `bin/orca-provider-exec`.                                                                                        |
| `orca-worktree-cow-clone`  | `native/worktree-cow-clone/main.c` (C11, pthread)                                                                                                                                                                                                                                                                                                                            | host `cc`                                                                                                                                                                                                                                                                                                                                                          | `node config/scripts/native-build/build-worktree-cow-clone.mjs` (writes the plain variant) or via prebuilds with `glibcFloor:'server'` (`build-orcad-prebuilds.mjs:292-301`). Same hardening + `-pthread`; Linux cross-arch refused (`:105-107`).                                                                                                                                                                                                                                                                                               | `native/worktree-cow-clone/.build/orca-worktree-cow-clone`; slot file `worktree-cow-clone/orca-worktree-cow-clone`; slot `bin/orca-worktree-cow-clone`.                                                                                   |
| `journal-file-lock`        | `native/journal-file-lock/main.c`                                                                                                                                                                                                                                                                                                                                            | host `cc`                                                                                                                                                                                                                                                                                                                                                          | `node config/scripts/native-build/build-journal-file-lock.mjs`; prebuilds call `buildJournalFileLock(<buildDir>/journal-file-lock)` (`build-orcad-prebuilds.mjs:303-305`). `-O2 -Wall -Wextra -Werror` + hardening/static.                                                                                                                                                                                                                                                                                                                      | `out/orcad-prebuilds/<slot>/journal-file-lock` → slot `node_modules/node-pty/build/Release/journal-file-lock`.                                                                                                                            |
| `pty.node`                 | node-pty **1.1.0** (`package.json` `^1.1.0`; patched by `config/patches/node-pty@1.1.0.patch` through pnpm `patchedDependencies`: `.symver` glibc pins guarded by `__x86_64__` and `-Wl,--no-as-needed,-l:libutil.so.1,-l:libpthread.so.0,--as-needed`; asserted by `assertNodePtyPatchApplied`, `build-orcad-prebuilds.mjs:109-129`), node-addon-api 7.1.0, node-gyp 13.2.0 | Node headers `node-v24.22.3-headers.tar.gz` (`NODE_RUNTIME_PIN.headers`, `:61-64`), downloaded and hash-verified by `preparePinnedNodeDir` (`pinned-node-downloads.mjs:65-86`; cache `out/node-runtime-cache` or `ORCA_NODE_RUNTIME_CACHE_DIR`); **N-API pinned to 8** (`SLOT_NAPI_VERSION`, `orcad-prebuild-slot-contents.mjs:20`; gypi `:90-107`).               | Prebuilds (after `pnpm install` applies the patch): `node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON config/scripts/orcad-distribution/prebuilds/build-orcad-prebuilds.mjs --slot=linux-riscv64-glibc` (does node-pty + the three C helpers + terminal-host, writes `manifest.json`). Equivalent manual node-gyp: staged copy of node-pty (`compileNodePty`, `:170-214`) then `node node_modules/node-gyp/bin/node-gyp.js rebuild --nodedir=<node-v24.22.3 headers dir> -- -I prebuild-compile.gypi` (`orcad-prebuild-node-gyp.mjs:20-60`). | `out/orcad-prebuilds/linux-riscv64-glibc/pty.node` → slot `node_modules/node-pty/build/Release/pty.node`.                                                                                                                                 |
| `watcher.node`             | @parcel/watcher **2.6.0** (`package.json` `^2.6.0`); its `optionalDependencies` list has **no `linux-riscv64` package** (`pnpm-lock.yaml` snapshot: android-arm64, darwin-_, freebsd-x64, linux-arm-_, linux-arm64-_, linux-x64-_, win32-*)                                                                                                                                  | node-addon-api 7.1.1, node-gyp                                                                                                                                                                                                                                                                                                                                     | orcad normally **downloads** `@parcel/watcher-<target>-2.6.0.tgz` from npm and checks lockfile integrity (`orcad-watcher-package.mjs:24-86`) — impossible for riscv64. Source build: `cd node_modules/@parcel/watcher && node ../../node-gyp/bin/node-gyp.js rebuild` → `build/Release/watcher.node` (N-API; headers are arch-neutral).                                                                                                                                                                                                         | slot `node_modules/@parcel/watcher/watcher.node`.                                                                                                                                                                                         |
| `rg`                       | `@vscode/ripgrep-universal` **1.18.0** (`package.json`); bins `node_modules/@vscode/ripgrep-universal/bin/<os>-<arch>/rg` for the six `REMOTE_BUNDLE_PLATFORMS`; copied into `ripgrep/<plat>/rg` by `build-orcad.mjs:232-244`; licenses from `resources/licenses/ripgrep` (`:245-247`)                                                                                       | upstream static (musl) build per platform; the bundled rg _version_ is whatever ripgrep-universal 1.18.0 ships (`node_modules` is not installed in this worktree, so the exact rg version was not verifiable here — read `rg --version` from an installed app)                                                                                                     | no riscv64 bin is published → build BurntSushi/ripgrep from source on the K3 (`cargo install ripgrep` or the distro package) and stage it as `ripgrep/linux-riscv64/rg`; `build-orcad.mjs:237-240` needs an alternate source for targets without a universal bin.                                                                                                                                                                                                                                                                               | slot `ripgrep/linux-riscv64/rg`.                                                                                                                                                                                                          |

Slot gate caveat on the K3: `linuxSlotRecord` (`build-orcad-prebuilds.mjs:229-264`) runs
`verifyLinuxGlibcFloor(slotDir, { targetArch: process.arch, glibcFloor: SERVER_SLOT_GLIBC_FLOOR })` = **glibc 2.28**
(`verify-linux-glibc-floor.cjs:31-36`). Binaries built on glibc 2.43 with gcc 15 need `GLIBC_2.34+` (crt) and, under gcc 15's
default `-std=gnu23`, `__isoc23_*@GLIBC_2.38` symbols. The C helpers pass via `-static`; **`pty.node` is a shared object
and fails the 2.28 floor**. riscv64 therefore needs its own floor (the oldest mainstream riscv64 ports are Ubuntu 22.04 /
Debian 12 ≈ glibc 2.35–2.36), see §6.1. `findArchViolation` currently returns `null` for an unknown arch
(`:183-185`), so arch is silently unchecked until `ELF_MACHINE_BY_ARCH.riscv64` exists.

Prebuild smoke on the builder: `node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON config/scripts/orcad-distribution/prebuilds/build-orcad-prebuilds.mjs --smoke`
(`orcad-prebuild-smoke.mjs`); per-runner trees are unioned with `merge-orcad-prebuilds.mjs <tree>…` before the desktop
template validates `--require-slots`.

## 6. Upstream design

### 6.1 Where riscv64 belongs — files to change

Target name `linux-riscv64-glibc` (follows `linux-${arch}-${libc}`; a musl variant can follow the same recipe).

| File                                                                                                                                                                                                                                | Change                                                                                                                                                                                                                                                                                           |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `src/main/ssh/remote-host/ssh-remote-platform.ts`                                                                                                                                                                                   | `'linux-riscv64'` in `RelayPlatform`; `'riscv64'` in `RemoteArchitecture`; `parseUnameToRelayPlatform`: `riscv64` → `'riscv64'`; `PLATFORM_INFO['linux-riscv64']` (posix dialect).                                                                                                               |
| `src/shared/node-runtime/node-runtime-pin.ts`                                                                                                                                                                                       | `'linux-riscv64-glibc'` in `SERVER_TARGETS`; the `NODE_RUNTIME_ASSETS` entry from §3.1.                                                                                                                                                                                                          |
| `config/scripts/node-runtime/archive-identity/update-node-runtime-pin.mjs`                                                                                                                                                          | Generate the riscv64 (unofficial) asset so the `@generated` block stays reproducible.                                                                                                                                                                                                            |
| `src/shared/remote-runtime/orcad-distribution/remote-bundle-artifacts.ts`                                                                                                                                                           | `'linux-riscv64'` in `REMOTE_BUNDLE_PLATFORMS`.                                                                                                                                                                                                                                                  |
| `src/shared/remote-runtime/orcad-distribution/orcad-artifacts.ts`                                                                                                                                                                   | `'ripgrep/linux-riscv64/rg'` in `ORCAD_RIPGREP_ARTIFACTS`.                                                                                                                                                                                                                                       |
| `config/scripts/native-build/native-binary-format.mjs`                                                                                                                                                                              | `ELF_MACHINES.riscv64 = 243` (`EM_RISCV`, `0xf3`).                                                                                                                                                                                                                                               |
| `config/scripts/native-build/linux/verify-linux-glibc-floor.cjs`                                                                                                                                                                    | `ELF_MACHINE_BY_ARCH.riscv64 = 0xf3`, `ARCH_BY_ELF_MACHINE[0xf3] = 'riscv64'`, `ARCH_TOKEN_PATTERN` += `riscv64`; new `RISCV64_SLOT_GLIBC_FLOOR` (propose glibc 2.36 / `GLIBCXX_3.4.30` / `CXXABI_1.3.13` = Debian 12 riscv64; confirm against the Node binary's own needs with `objdump -p node | grep GLIBC_`) exported alongside the server/compat floors. |
| `config/scripts/orcad-distribution/prebuilds/orcad-prebuild-slot-contents.mjs`                                                                                                                                                      | `slotGlibcFloor(slot)` → the riscv64 floor for `linux-riscv64-*`.                                                                                                                                                                                                                                |
| `config/scripts/native-build/rust-binary-build.mjs`                                                                                                                                                                                 | `TARGETS.linux.riscv64 = 'riscv64gc-unknown-linux-gnu'` (cross path; native builds unaffected).                                                                                                                                                                                                  |
| `config/scripts/native-build/posix/build-provider-exec.mjs`                                                                                                                                                                         | Target regex += `riscv64`; `riscv64-linux-gnu-gcc` case for the Docker desktop cross toolchain.                                                                                                                                                                                                  |
| `config/scripts/orcad-distribution/prebuilds/build-orcad-prebuilds.mjs`                                                                                                                                                             | `MATRIX_SLOTS` += `'linux-riscv64-glibc'`.                                                                                                                                                                                                                                                       |
| `config/scripts/orcad-distribution/server-bundle/orcad-watcher-package.mjs`                                                                                                                                                         | When the lockfile pins no `@parcel/watcher-<target>`, build from source in `node_modules/@parcel/watcher` with node-gyp and cache under `out/.orcad-watchers/<version>/<target>-src/`.                                                                                                           |
| `config/scripts/orcad-distribution/server-bundle/build-orcad.mjs`                                                                                                                                                                   | ripgrep source fallback for targets without a ripgrep-universal bin (e.g. `resources/ripgrep-extra/<os>-<arch>/rg`, or an env override).                                                                                                                                                         |
| `config/scripts/orcad-distribution/prebuilds/pinned-node-downloads.mjs`                                                                                                                                                             | No change: the unofficial archive already has the `node-v<ver>-linux-riscv64/bin/node` layout.                                                                                                                                                                                                   |
| `.github/workflows/orca-server-artifact.yml` (`:56-62` matrix, `:134` prebuilds, `:154` template), `publish-bun-linux-server.yml` (`:45-55`)                                                                                        | Matrix += `arch: riscv64` on a **self-hosted riscv64 runner label** (GitHub offers no riscv64 runners). Fallback: a QEMU/binfmt riscv64 container job on x64 for node-pty/C/cargo (slow but the artifacts are small); Node is downloaded, not built.                                             |
| `src/main/orcad/updates/orcad-remote-updater-eligibility.ts:37-43`, `orcad-remote-updater-staging.ts:69`, `orcad-remote-updater.ts:66`, `orcad-release-archive.ts:201-207`, `orcad-release-source.ts` (`orcadLinuxServerAssetName`) | Map `riscv64` → `linux-riscv64-glibc` / asset name if host self-update is in scope (otherwise leave gated off like arm64).                                                                                                                                                                       |
| `src/main/node-runtime/linux-libc-probe.ts:47-51`                                                                                                                                                                                   | Add `/lib/ld-linux-riscv64-lp64d.so.1` and `/lib/riscv64-linux-gnu/libc.so.6` to the loader/libc fallback probes.                                                                                                                                                                                |
| `src/main/managed-server/install/orcad-remote-context.ts:101-102`                                                                                                                                                                   | Message: "x64, arm64 or riscv64".                                                                                                                                                                                                                                                                |
| `docs/development.md`, `docs/reference/linux-glibc-compatibility.md` (referenced by the floor checker's error text)                                                                                                                 | riscv64 floor, runner and build notes.                                                                                                                                                                                                                                                           |
| Tests that own the behaviour (add cases, no new files)                                                                                                                                                                              | `ssh-remote-platform*.test.ts` (uname mapping, `PLATFORM_INFO` completeness), `verify-linux-glibc-floor` tests (`EM_RISCV`, floor selection), `native-binary-format` tests, node-runtime-pin tests, `orcad-artifacts` ripgrep tests, `verify-packaged-orcad-template` tests.                     |

### 6.2 CI producing the natives

- **Node**: `node-v24.22.3-linux-riscv64.tar.gz` from unofficial-builds (already published); pin via
  `update-node-runtime-pin.mjs`. No Node build needed.
- **node-pty + C helpers + Rust host**: native riscv64 job running `build-orcad-prebuilds.mjs --slot=linux-riscv64-glibc`
  inside a Debian 12 (`glibc 2.36`) riscv64 container so the recorded `glibc` need stays ≤ the floor and the binaries load
  on the oldest supported hosts. Without a native runner: cross-compile the C helpers and node-pty with
  `riscv64-linux-gnu-gcc` (`CC`/`CXX` for node-gyp; headers are arch-neutral) and the Rust host with
  `cargo zigbuild --target riscv64gc-unknown-linux-gnu` — both inside a new riscv64 stage of the existing Docker floor
  toolchain (`native/wayland-clipboard/Dockerfile`, used by `build-provider-exec.mjs:178-196`). The objdump floor check
  runs on the build host regardless of how the binaries were produced.
- **watcher**: source build in the same job (`orcad-watcher-package.mjs` fallback). **ripgrep**: `cargo build --release`
  in the same job.
- **Template**: `pnpm build:orcad-template --targets linux-riscv64-glibc` on the runner; merge with
  `merge-orcad-prebuilds.mjs` into the desktop template matrix like every other slot
  (`build-orcad-template.mjs:279-315`).

### 6.3 PR plan

- **Title**: `feat(orcad): add linux-riscv64-glibc managed-server target`
- **Scope**: desktop-side platform mapping + Node pin + template/artifact manifests + native-build arch tables + watcher and
  ripgrep source-build fallbacks + CI matrix + (optional) host self-update arch mapping. No protocol or host-side changes.
- **Test evidence**: unit cases for uname parsing, ELF machine, floor selection; `pnpm build:orcad-prebuilds --require-slots`
  with the 9-slot matrix; `verify-packaged-orcad-template`; `pnpm smoke:orcad-terminal` on the riscv64 runner;
  `orca-server-artifact` smoke on a riscv64 image; SSH connect from a packaged desktop to an Ubuntu riscv64 host — first
  connect installs (Node from unofficial-builds, slot upload), second connect reuses, desktop upgrade replaces the slot with
  host-copied natives; `node --version` self-test and the PTY/watcher preflight pass.
- **Rollout**: pure table addition — hosts select the target only when `uname -m` reports `riscv64`; no flag needed.

## 7. Minimal local patch set (this worktree, not applied — research only)

Goal: a desktop built from this tree connects to the K3 over SSH, installs a riscv64-correct slot once, and never
overwrites it with foreign natives. The patch splits into (A) desktop runtime code on the Mac and (B) build scripts on the
K3, where the natives are built natively. Nothing needs to be patched on the K3 _as a host_; §7.5 pre-seeding is optional.

### 7.1 (A) Desktop runtime — required on the Mac (4 edits)

**P1 — `src/main/ssh/remote-host/ssh-remote-platform.ts`**

```ts
export type RelayPlatform =
  | 'linux-x64'
  | 'linux-arm64'
  | 'linux-riscv64'        // add
  …
// parseUnameToRelayPlatform, after the aarch64 branch (:30-31):
  } else if (normalizedArch === 'riscv64') {
    relayArch = 'riscv64'
  }
type RemoteArchitecture = 'x64' | 'arm64' | 'riscv64'          // :46
const PLATFORM_INFO: Record<RelayPlatform, RemoteHostPlatform> = {
  …
  'linux-riscv64': {                                        // add, mirror 'linux-arm64' (:71-79)
    relayPlatform: 'linux-riscv64', os: 'linux', arch: 'riscv64',
    pathFlavor: 'posix', commandDialect: 'posix', pathSeparator: '/', pathDelimiter: ':'
  },
```

**P2 — `src/shared/node-runtime/node-runtime-pin.ts`**: add `'linux-riscv64-glibc'` to `SERVER_TARGETS` (`:4-13`) and the
asset block from §3.1 to `NODE_RUNTIME_ASSETS` (`:77-134`). Use the self-built runtime instead by substituting
`executableSha256 = sha256(/opt/node-v24.22.3-linux-riscv64-built/bin/node)`, `executableSize = stat -c %s` of it, and
`archiveSha256` of a tarball with top-level dir `node-v24.22.3-linux-riscv64` containing `bin/node` (keep `archive` named
`node-v24.22.3-linux-riscv64.tar.gz` so `nodeRuntimeExecutablePath` resolves the member).

**P3 — `src/shared/remote-runtime/orcad-distribution/remote-bundle-artifacts.ts`**: add `'linux-riscv64'` to
`REMOTE_BUNDLE_PLATFORMS` (`:5-12`).

**P4 — `src/shared/remote-runtime/orcad-distribution/orcad-artifacts.ts`**: add `'ripgrep/linux-riscv64/rg'` to
`ORCAD_RIPGREP_ARTIFACTS` (`:144-151`).

Why only four: the template materializer, completeness probes, runtime store, launcher `BUILD` and download URLs all
derive from P2–P4; `orcadTargetShipsTerminalHost/WorktreeCowClone` (`linux-*` + `-glibc`) and `orcadNodePtySlotFiles`
already produce the right file list for `linux-riscv64-glibc` (`:20-26, 91-108, 361-384`).

### 7.2 (B) Build scripts — required where the template is built (K3)

**P5 — `config/scripts/native-build/native-binary-format.mjs:11`**:
`const ELF_MACHINES = { arm64: 183, x64: 62, riscv64: 243 }`

**P6 — `config/scripts/native-build/linux/verify-linux-glibc-floor.cjs`**:
`ELF_MACHINE_BY_ARCH = { x64: 0x3e, arm64: 0xb7, riscv64: 0xf3 }` (`:142`);
`ARCH_BY_ELF_MACHINE = { 0x3e: 'x64', 0xb7: 'arm64', 0xf3: 'riscv64' }` (`:143`);
`ARCH_TOKEN_PATTERN = /(?:^|[^a-z0-9])(arm64|aarch64|x64|x86_64|riscv64)(?:[^a-z0-9]|$)/i` (`:169`); `ARCH_BY_TOKEN` +=
`riscv64: 'riscv64'` (`:170`); add
`RISCV64_SLOT_GLIBC_FLOOR = glibcFloorProfile('glibc 2.36 (Debian 12 riscv64)', [2, 36], [3, 4, 30], [1, 3, 13])` next to
`SERVER_SLOT_GLIBC_FLOOR` (`:31-36`) and export it (`:445-470`). For a K3-only local build, a floor that matches the
binaries actually produced there (`objdump -p … | grep GLIBC_`, e.g. `[2, 38]`) is acceptable; the value only gates the build.

**P7 — `config/scripts/orcad-distribution/prebuilds/orcad-prebuild-slot-contents.mjs:63-66`**:
`if (slot.startsWith('linux-riscv64-')) return floors.RISCV64_SLOT_GLIBC_FLOOR` before the server floor.

**P8 — `config/scripts/native-build/posix/build-provider-exec.mjs:47`**:
`/^(darwin|linux)-(x64|arm64|riscv64)(?:-(glibc|glibc217|musl))?$/`.

**P9 — `config/scripts/native-build/rust-binary-build.mjs:27`**:
`linux: { x64: 'x86_64-unknown-linux-gnu', arm64: 'aarch64-unknown-linux-gnu', riscv64: 'riscv64gc-unknown-linux-gnu' }`
(not exercised by a native build; keeps the table total).

**P10 — `config/scripts/orcad-distribution/prebuilds/build-orcad-prebuilds.mjs:57-66`**: `MATRIX_SLOTS` +=
`'linux-riscv64-glibc'` (needed for `--require-slots` validation).

**P11 — `config/scripts/orcad-distribution/server-bundle/orcad-watcher-package.mjs:49-53`**: before the npm lookup,
`const local = process.env.ORCAD_WATCHER_NODE_PATH; if (local) { verifyNativeBinaryFormat(local, <platform>, <arch>, { libc }); return local }`.

**P12 — `config/scripts/orcad-distribution/server-bundle/build-orcad.mjs:237-240`**: ripgrep source — if
`node_modules/@vscode/ripgrep-universal/bin/<plat>/rg` is absent, copy from `${process.env.ORCAD_RIPGREP_EXTRA_DIR}/<plat>/rg`
(or `resources/ripgrep-extra/<plat>/rg`).

### 7.3 Procedure

**On the K3** (checkout of the patched tree, Node 24.22.3 on `PATH`, corepack pnpm `12.18.0`):

```sh
ELECTRON_SKIP_BINARY_DOWNLOAD=1 pnpm install --frozen-lockfile   # applies config/patches/node-pty@1.1.0.patch; Electron has no riscv64 build
grep -c 'no-as-needed,-l:libutil.so.1' node_modules/node-pty/binding.gyp          # expect 1
ls node_modules/@parcel/watcher/build/Release/watcher.node 2>/dev/null \
  || (cd node_modules/@parcel/watcher && node ../../node-gyp/bin/node-gyp.js rebuild)
export ORCA_WATCHER_NODE_PATH="$PWD/node_modules/@parcel/watcher/build/Release/watcher.node"
mkdir -p resources/ripgrep-extra/linux-riscv64 && cp "$(command -v rg)" resources/ripgrep-extra/linux-riscv64/rg   # or a from-source cargo build
rustup toolchain install 1.101.0 2>/dev/null || true                                          # or: export RUSTUP_TOOLCHAIN=<distro toolchain>
node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON config/scripts/orcad-distribution/prebuilds/build-orcad-prebuilds.mjs --slot=linux-riscv64-glibc
node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON config/scripts/orcad-distribution/prebuilds/build-orcad-prebuilds.mjs --smoke
pnpm build:orcad-template --targets linux-riscv64-glibc                                       # -> out/orcad-template (single target)
# or a full slot with .version for inspection:
node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON config/scripts/orcad-distribution/prebuilds/build-orcad-node.mjs --target linux-riscv64-glibc --out-dir out/orcad-riscv64
```

`build-orcad-node.mjs` on the K3 takes the `isCurrent` branch (`build-orcad-node.mjs:82-84`): `placeRuntime` →
`ensurePinnedNodeExecutable({ target })` reuses `process.execPath` **when its hash equals the pin** (`pinned-node-downloads.mjs:100-102`)
— i.e. with the self-built pin no download happens; with the unofficial pin it downloads the 58 MB archive on the K3.
`checkNodeEntries` (`build-orcad.mjs:280-342`) runs the JS smoke under the K3's Node with native slot files, which is the
correct arch there (on the Mac the same smoke could trip over a riscv64 `pty.node` — another reason to build on the K3).

Copy `out/orcad-template` to the Mac (or point `ORCA_ORCAD_TEMPLATE_PATH` at it). For a full multi-host template, merge the
riscv64 target into a template restored from CI (`qualified-orcad-template.yml` artifact): add `targets/linux-riscv64-glibc/`
and the matching `targets["linux-riscv64-glibc"]` object to `orcad-template.json` (schema 5 packaged templates need the
`packagedRipgrep: true` form and the rg under `Resources/ripgrep/linux-riscv64/` — see `compact-packaged-orcad-ripgrep.cjs`).

**On the Mac** (patched tree): `pnpm install`, `pnpm dev` (`out/orcad-template` present, or `ORCA_ORCAD_TEMPLATE_PATH` set),
add the K3 as an SSH host, connect. Expect: `Remote reported an unsupported platform` gone; the desktop materializes
`<userData>/orcad-artifacts/linux-riscv64-glibc/0.1.0+<hash>/`, downloads (or finds in cache) the Node archive, uploads
Node + slot, preflights, launches, writes `orcad-active.json`. Second connect → `reused`/`already-current` with no upload.

### 7.4 On-host layout to pre-create (optional, saves the Node upload; everything else is uploaded correctly by the patched desktop)

```
~/.orca-remote/                                   # RELAY_REMOTE_DIR (remote-install-root.ts)
└── runtimes/
    └── node-<H2>/                                # H2 = NODE_RUNTIME_ASSETS['linux-riscv64-glibc'].executableSha256 from the patched pin
        ├── bin/node                              # 0755; sha256sum == H2 (copy of the pinned node)
        └── .verified                             # empty file — what the installer writes after verifying (orcad-remote-node-runtime-commands.ts:178)
```

With this in place `probeRemoteNodeRuntimeCommand` answers `ORCA_NODE_RUNTIME_READY` and the installer reports `cached`.
Alternative without touching the host: drop the tarball at
`~/Library/Application Support/Orca/orcad-artifacts/node/archives/node-v24.24.0-linux-riscv64.tar.gz` on the Mac (offline
archive cache, §1.9; the cache checks the pinned filename and `archiveSha256`, so it must be the current pinned archive) so the desktop uploads instead of downloading.

Pre-creating the whole slot (`~/.orca-remote/orcad-<FULLVERSION>/` + `.install-complete`) and
`orcad-active.json` (`{"schemaVersion":1,"active":"<FULLVERSION>","previous":null,"activatedAt":"…","snapshot":null,"activeAppVersion":"<desktop version>"}`)
is possible — the completeness probe is existence-only and the noop plan skips the restart — but `FULLVERSION` must equal the
desktop's materialized `.version` byte-for-byte, so take it from `~/Library/Application Support/Orca/orcad-artifacts/linux-riscv64-glibc/<dir>`
after the first materialization. Not recommended for a first run: let the installer do it once and observe.

Do **not** pre-create `orcad-machine.json`; the installer writes the claim itself (`orcad-remote-context.ts:201-204`).

### 7.5 Verification checklist on the K3

- `node --version` → `v24.24.0` on the riscv64 slot (its per-target pin; other slots report the base pin, currently
  `v24.22.3`); `node --disable-wasm-trap-handler --wasm-max-mem-pages=1024 -e 1` (launch flags,
  `orcad-remote-runtime.ts:60`).
- `~/.orca-remote/orcad-<v>/bin/orca-terminal-host --version` prints `orca-terminal-host …`; `file` shows
  `UCB RISC-V` for `bin/*`, `node_modules/node-pty/build/Release/pty.node`, `watcher.node`, `ripgrep/linux-riscv64/rg`.
- `~/.orca-remote/orcad-<v>/orcad.log` free of `rust_pty_host_unavailable`, `ORCA_NODE_PTY_*` load errors, watcher
  subscribe failures; readiness line `{"type":"orca_server_ready",…}` in `.orcad-readiness`.
- `objdump -p ~/.orca-remote/orcad-<v>/node_modules/node-pty/build/Release/pty.node | grep -A3 'Version References'` → the
  GLIBC needs recorded in the prebuild manifest (`out/orcad-prebuilds/manifest.json` → `slots["linux-riscv64-glibc"].glibc`).
- Second connect: desktop log shows the cached-slot probe returning `reused` (no `.stage-*` dirs appear under `~/.orca-remote`).
- Linker pitfall to watch: the node-pty patch's `-l:libutil.so.1 -l:libpthread.so.0` relies on glibc ≥ 2.34 keeping those
  stub DSOs in `libc6`; if `node-gyp` fails to find them, strip the ldflag the way the musl path does
  (`bindingGypForLibc`, `build-orcad-prebuilds.mjs:134-144`) — the `.symver` pins are `__x86_64__`-guarded and inactive on riscv64.

## 8. Risks / open questions

- **glibc floor for the riscv64 slot** (§5 caveat): needs a decision (2.35/2.36) and a builder image at that floor; the
  unofficial Node binary's own floor should be measured and aligned.
- **Rust toolchain**: the repo pins 1.101.0; the K3 has 1.93. rustup can install the pin if the host has network;
  otherwise build with the distro toolchain and accept possible clippy/`trim-paths` differences (none expected on ≥ 1.81).
- **Self-built vs unofficial Node**: the user's K3 Node carries a V8 riscv patch; the unofficial binary may or may not
  behave identically on the SpacemiT core. Test both; the pin decides which one ships.
- **Template completeness**: a single-target template breaks connections to other architectures from that desktop; merge
  into a full template for daily use.
- **Legacy relay path** (`src/main/ssh/legacy-relay/`) remains x64/arm64-only; irrelevant for the managed orcad flow.
- The bundled ripgrep version could not be read in this worktree (no `node_modules`); confirm from an installed app before
  building a riscv64 replacement so the feature set matches.
- Everything above is static analysis of the tree; the first end-to-end run on the K3 is the real test. No product code was
  changed and no PR was opened in this task.

## 9. Implementation status and K3 evidence (2026-12-29)

§7 was then implemented on this branch (`feat(orcad): add linux-riscv64-glibc managed-server target`, PR stablyai/orca#91125).
What differs from §7, and what the first hardware run showed:

### 9.1 What landed

- Desktop: `linux-riscv64` in `RelayPlatform`/`REMOTE_HOST_PLATFORMS` (`ssh-remote-platform.ts`), `riscv64` in
  `RemoteArchitecture` and the telemetry `host_arch` enum; the composed deployment target is validated with
  `isNodeRuntimeTarget` (`pinned-runtime-host-target.ts`) instead of being asserted by the type, so an unpinned pair such
  as `linux-riscv64-musl` reports "no Orca runtime supports …" instead of failing to compile.
- Pin: `SERVER_TARGETS`/`NODE_RUNTIME_ASSETS` gain `linux-riscv64-glibc` (unofficial `node-v24.24.0-linux-riscv64.tar.gz`,
  archive `6874917367d1…341e98`, executable `cf49c07e729b…a596`, 116,919,888 B, `version: '24.24.0'` override);
  `node-dist-archive-name.mjs` maps the target.
- ripgrep: no source build needed — `@vscode/ripgrep-universal@1.18.0` ships `bin/linux-riscv64/rg` (15.0.0, ≤ `GLIBC_2.34`),
  so only the artifact manifest entry (`orcad-artifacts.ts`) was added.
- Natives: `config/scripts/orcad-distribution/prebuilds/build-orcad-prebuilds-cross.mjs` cross-builds the whole slot
  (`node-pty`, `@parcel/watcher`, `orca-terminal-host` via `buildOrcaTerminalHost` with cargo's target-keyed linker,
  the three static C helpers) and writes the standard `out/orcad-prebuilds/linux-riscv64-glibc/` + manifest entry;
  `cross-riscv64.Dockerfile` reproduces it locally (bookworm, glibc 2.36 sysroot, x86_64 or arm64 Docker host).
  `orcad-watcher-package.mjs` falls back to a source/cross-built `watcher.node` (cached under
  `out/.orcad-watchers/<version>/<target>-src/`, overridable with `ORCA_WATCHER_NODE_PATH`) for targets the lockfile has no
  `@parcel/watcher-<target>` package for, and stages a copy of the package instead of building inside `node_modules`.
- Floor: `RISCV64_SLOT_GLIBC_FLOOR` = glibc 2.38 / GLIBCXX 3.4.32 / CXXABI 1.3.13 — measured from the unofficial Node binary,
  not estimated as in §8. The verifier's "imports openpty but libutil.so.1 is not in DT_NEEDED" rule is now arch-aware:
  on riscv64 glibc has exported `openpty`/`forkpty`/`cfsetispeed` from `libc.so.6` since the port's first release
  (`openpty@GLIBC_2.34` in the 2.36 sysroot; `libutil.so.1` has neither), so only x86_64/aarch64 need the provider check.
  `pty.node` still links `-l:libutil.so.1` as the patch prescribes.
- CI: `linux_riscv64_cross` lane in `.github/workflows/node-server-tests.yml` (ubuntu-22.04, apt cross gcc, glibc 2.35
  sysroot) cross-builds and gates the slot, uploads `orcad-prebuild-riscv64` + `orcad-watcher-riscv64`; `desktop_template`
  depends on it and stages the watcher into `out/.orcad-watchers`. Steps are `hashFiles`-guarded for older source tags.

### 9.2 Why not zig (§7's original plan)

Measured inside the toolchain container: zig 0.17.1 `cc` reads gyp's `-march=rv64gc` (Node's own `common.gypi` adds it for
riscv64) as a CPU name and fails; with zig's glibc stubs `-lutil` folds into `libc.so.6`, so `pty.node` loses
`DT_NEEDED libutil.so.1` — exactly the failure `config/patches/node-pty@1.1.0.patch` prevents. A real sysroot
(`gcc-riscv64-linux-gnu`) keeps the dependency and accepts the flag; node-gyp still derives `OS` from the host, so the
build runs on Linux (container locally, runner in CI).

### 9.3 Build and gate results

- Cross slot: `manifest: linux-riscv64-glibc (glibc 2.34, N-API 8)`; all six ELFs `EM_RISCV`; `pty.node` needs
  `libutil.so.1 libpthread.so.0 libstdc++.so.6 libgcc_s.so.1 libc.so.6`; terminal host `libgcc_s.so.1 libc.so.6`; the C
  helpers are static `ET_EXEC`; floor gate OK against 2.38.
- Template: `pnpm -C mobile install && pnpm build:mobile-web && pnpm build:orcad-template --targets linux-riscv64-glibc`
  → `[build-orcad-template] ok — 1 targets` (`0.1.0+fca5900fe56e` after the re-pin); target carries `.server-target`, `.runtime-node` (`cf49c07e…`, Node 24.24.0),
  `ripgrep/linux-riscv64/rg`, `bin/orca-{terminal-host,provider-exec,worktree-cow-clone}`,
  `node_modules/node-pty/build/Release/{pty.node,journal-file-lock}`, `node_modules/@parcel/watcher/watcher.node`.
- Gates: `pnpm check:changed` 39/39 (after the packaged-template fixture learned `EM_RISCV`), `tc:node`/`tc:web` green,
  new unit tests in `ssh-remote-platform.test.ts`, `check-node-runtime-pin.test.mjs`, `native-binary-format.test.mjs`.

### 9.4 K3 run with the patched dev desktop (2026-12-29)

Driven through the dev instance's renderer bridge (`window.api.ssh.addTarget`, then
`window.api.runtimeEnvironments.managedOrcad.deploy({ name, sshTargetId })` = IPC `runtimeEnvironments:deployOrcad`):

- Platform detection accepted `riscv64`, the riscv64 template was materialized, the pinned Node store landed as
  `~/.orca-remote/runtimes/node-9c8c8df394272c2ad69becb08c1e2028b271cd35b450ed98ca3c67c1fa1c68d0/`, the slot as
  `~/.orca-remote/orcad-0.1.0+58118f8fc9f1/` with `orcad-machine.json` beside it — every desktop-side gate from §0 is passed.
- The deploy settled as `installed-not-activated` / `orcad_candidate_preflight_failed`: the candidate profile preflight
  exited **139 (segfault)**. Cause, measured on the board: the bundled **unofficial Node 24.22.3 riscv64 binary crashes as
  soon as it executes JS** (`node --version` works, `node -e 'console.log(1)'` segfaults; `--jitless` runs fine). It is a
  plain `rv64imafdc_zicsr_zifencei_zmmul` build and the X100 ISA is a superset, so this is a V8 JIT problem on the SpacemiT
  core, not a missing extension; the K3's self-built Node 24.22.3 (V8 riscv patches) runs the same script fine.
- With the self-built Node, the cross-built slot itself works on the hardware: `pty.node` spawns a PTY shell
  (`PTY_OK`, `riscv64`, exit code propagated), `watcher.node` subscribes, `bin/orca-terminal-host` runs,
  `rg` reports 15.0.0. So the natives and the install chain are correct; the pinned runtime is the only blocker.

### 9.5 Open items for upstream

1. **Runtime**: resolved — riscv64 pins Node 24.24.0 per target (§9.1): the 24.22.x unofficial build carries V8 bug
   nodejs/node#67655 (every script segfaults in `Runtime_InstallBaselineCode` since v24.22.0; fixed by the cherry-pick in
   nodejs/node#67430, landed in v24.23.0 while the V8 version string stays 13.6.233.17). A per-target version override keeps
   every other target on 24.22.3; a global bump would move all shipped runtimes and need re-measured floors.
2. First CI run of the `linux_riscv64_cross` lane and the template merge awaits maintainer approval of the PR's workflows
   (runs from a first-time fork contributor sit at `action_required`).
3. Template completeness (§8) still applies to the local dev desktop: it only carries `linux-riscv64-glibc`.

### 9.6 Using the board as a runtime (terminal session, worker)

With the slot active, the board is an ordinary Orca server (`orca host list` prints `orca server k3-riscv64 linux`). Commands that
name its resources must carry `--environment k3-riscv64`; handles and selectors belong to the server that issued them.

- Workspace: the board had no repository, so a plain folder was registered as a folder workspace:
  `orca repo add --path /home/ubuntu/orca-workspace/k3-scratch --kind folder --environment k3-riscv64` (the
  `project setup-existing-folder` route needs a pre-existing project identity and rejects an ad-hoc id). Select it with
  `--worktree path:/home/ubuntu/orca-workspace/k3-scratch` (or `folder:<id>` from `orca worktree ps --environment k3-riscv64`).
- Terminal: `orca terminal create --worktree path:… --environment k3-riscv64 --command '…'` opens a PTY through the
  managed orcad; `orca terminal show --terminal <handle> --environment k3-riscv64` returns the screen preview.
- Worker: `orca orchestration worker-start --from <caller terminal on the current server> --spec "<task>" --on k3-riscv64 --worktree path:… --agent <id>`
  (`--task <id>` instead of `--spec` also works; the start refuses without one of them).
  The worker's chat-or-terminal choice is the **worker server's** setting (`agentDefaultSurface`, or `nativeChatProviders[agent]`), sent as
  `settings.update` on that runtime; with `chat` the start launches the agent's ACP command (`dsh --profile acp`) through
  `orca-provider-exec`, with `terminal` it runs `dsh-tui .` in a PTY.
- Installed agents are listed by `orca agent installed --worktree path:… --environment <server>` (`agent list` lists live agent
  conversations, not installed agents).
- A dev desktop's CLI wrapper (`config/scripts/development/launch/orca-dev.mjs`) inherits `ORCA_AGENT_SESSION_TOOL_TOKEN` from an
  Orca session and then reaches the session's (production) runtime; run it with that variable unset.

#### Agent CLI: the board's existing dsh (2026-12-29)

The board runs DeepSeek Harness `dsh-v0.4.0-rc.1` from `~/dsh-src-040` as `dsh.service` (tsx-direct under the self-built Node
`/opt/node-v24.22.3-linux-riscv64-built`). Orca's `dsh` adapter probes for **both `dsh-tui` and `dsh` on PATH** (`detectCmd: 'dsh-tui'`,
`detectRequiredCommands: ['dsh']`), launches terminal mode as `dsh-tui .`, and chat mode as `dsh --profile acp` (ACP over stdio). The
managed orcad's PATH includes `/usr/local/bin`, so one wrapper lives there as `/usr/local/bin/dsh` (root, 0755) with `dsh-tui` and
`dst` symlinks to it:

```sh
#!/bin/sh
set -eu
DSH_SRC=/home/ubuntu/dsh-src-040
DSH_NODE=/opt/node-v24.22.3-linux-riscv64-built/bin/node
# One-shot profiles (headless) take launch-time credentials instead of the managed store; read them from the
# service's refs (`refs:` maps NAME to the key) without echoing them.
if [ -r "$HOME/.dsh/.credentials.yaml" ]; then
  for name in DEEPSEEK_API_KEY KIMI_CODING_API_KEY; do
    value=$(awk -v n="$name" '/^refs:/{f=1;next} f && $1==n":" {sub(/^[^:]*:[[:space:]]*/, ""); print; exit}' "$HOME/.dsh/.credentials.yaml")
    [ -n "$value" ] && export "$name=$value"
  done
fi
cd "$DSH_SRC"
export NODE_OPTIONS="--max-old-space-size=8192 --expose-gc --require $DSH_SRC/scripts/undici-guard.cjs"
case "${0##*/}" in
  dsh-tui|dst) set -- --profile tui "$@" ;;
esac
exec "$DSH_NODE" --expose-internals --import tsx/esm apps/cli/src/bin.ts "$@"
```

Plain `ssh ubuntu@<board> 'dsh --version'` → `0.4.0-rc.1`; `dsh --profile headless "reply with exactly: K3-DSH-OK"` → `K3-DSH-OK`;
`dsh --profile acp` boots and exits 0 on stdin EOF. `orca agent installed --environment k3-riscv64` then lists `dsh`.

**Known difference from newer dsh releases**: rc.1 ships the ACP app (`@deepseek-ai/dsh-acp-app`) but no `tui` profile; `dsh --profile tui`
fails with `profile "tui" does not exist; create it with 'dsh plugin --profile tui add <package>'` (the TUI is the separate `dsh-tui`
npm package, 0.2.x line). Orca therefore must launch dsh on this board in chat mode: the first `worker-start` ran in terminal mode and
failed at `agent_readiness`; after `settings.update { agentDefaultSurface: 'chat' }` on the K3 runtime the start ran `mode: structured`
and succeeded. The ACP app writes its sessions under the board's `~/.dsh/sessions` like the service does.
