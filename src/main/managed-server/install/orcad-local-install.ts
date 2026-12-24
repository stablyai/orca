import { createHash, randomUUID } from 'node:crypto'
import { open, readFile, rm, writeFile, type FileHandle } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { runProcess } from '@orca/process-host'
import type { NodeRuntimeTarget } from '../../../shared/node-runtime/node-runtime-pin'
import {
  ORCAD_CLI_MAIN_FILENAME,
  ORCAD_CLI_PACKAGE_FILENAME,
  ORCAD_NODE_RUNTIME_MARKER_FILENAME
} from '../../../shared/remote-runtime/orcad-distribution/orcad-artifacts'
import { RELAY_INSTALL_LOCK_NAME } from '../../../shared/remote-runtime/relay/relay-install-lock-name'
import { quotePosixShell } from '../../../shared/shell/launch/shell-argument-quoting'
import {
  execCommand,
  isUnconfirmedSshCommandTermination
} from '../../ssh/remote-exec/remote-exec-command'
import { remoteDirname, type RemoteHostPlatform } from '../../ssh/remote-host/ssh-remote-platform'
import {
  clearLocalInstallMarker,
  executablePermissionsCommand,
  ORCAD_LOCAL_UPLOAD_DIR,
  verifyLocalInstallArtifacts
} from './orcad-install-artifacts'
import type { OrcadHostTransport } from './orcad-host-transport'
import { remoteNodeRuntimeDir } from './orcad-remote-node-runtime-commands'
import type { InstallLockOwnerFile } from './remote-install-lock-commands'
import { INSTALL_LOCK_FENCE_EXIT_CODE } from './remote-install-lock-holder-commands'
import {
  LOCAL_INSTALL_GATE_FILENAME,
  localInstallGateFile,
  lockLocalInstallDescriptor,
  lockLocalInstallGate
} from './remote-install-local-gate'
import { probeRemoteInstallCompleteCommand } from './remote-install-completeness-command'
import type { RemoteInstallModel } from './remote-install-model'
import { uploadRemoteInstallDirectory, writeRemoteInstallFile } from './remote-install-transfers'
import { withRuntimeStoreLock } from './remote-node-runtime-store-lock'

async function cliMainDigest(dir: string): Promise<string | undefined> {
  const pkg: unknown = JSON.parse(await readFile(join(dir, ORCAD_CLI_PACKAGE_FILENAME), 'utf8'))
  if (!pkg || typeof pkg !== 'object' || Array.isArray(pkg)) {
    throw new Error('Invalid Orca CLI package metadata.')
  }
  if (!('cliMainSha256' in pkg)) {
    return undefined
  }
  if (typeof pkg.cliMainSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(pkg.cliMainSha256)) {
    throw new Error('Invalid Orca CLI digest.')
  }
  return pkg.cliMainSha256
}

export async function matchesLocalNodeCli(source: string, slot: string): Promise<boolean> {
  // Only the incoming release can distinguish a legacy CLI from a stripped cache.
  const expected = await cliMainDigest(source)
  try {
    if ((await cliMainDigest(slot)) !== expected) {
      return false
    }
    if (expected === undefined) {
      return true
    }
    const main = await readFile(join(slot, ORCAD_CLI_MAIN_FILENAME))
    return createHash('sha256').update(main).digest('hex') === expected
  } catch {
    return false
  }
}

export async function fenceLocalInstall(
  conn: OrcadHostTransport,
  host: RemoteHostPlatform,
  slot: string,
  owner: InstallLockOwnerFile,
  signal?: AbortSignal
) {
  const root = remoteDirname(slot, host)
  const gateFile = localInstallGateFile(host, slot)
  const unavailable =
    "printf '%s\\n' 'Local server update staging requires flock, ln -T and mv -T on the install filesystem.' >&2; exit 1"
  await execCommand(
    conn,
    [
      `umask 077; command -v flock >/dev/null && mkdir -p -- ${quotePosixShell(root)} || { ${unavailable}; };`,
      `probe=$(mktemp -- ${quotePosixShell(join(root, '.local-install-fence.XXXXXX'))}) || { ${unavailable}; };`,
      'trap \'rm -f -- "$probe" "$probe.moved"\' EXIT;',
      `( ${lockLocalInstallGate('"$probe"')} mv -nT -- "$probe" "$probe.moved" && ln -T -- "$probe.moved" "$probe" && { [ -f ${gateFile} ] || ln -T -- "$probe" ${gateFile} 2>/dev/null || [ -f ${gateFile} ]; } ) || { ${unavailable}; };`
    ].join(' '),
    {
      signal
    }
  )
  // The gate file stays in the store, outside every replaceable slot generation.
  const gate = lockLocalInstallGate(gateFile, undefined, 'publication')
  const ownerFile = quotePosixShell(join(slot, RELAY_INSTALL_LOCK_NAME, owner.fileName))
  const check = `[ "$(cat ${ownerFile} 2>/dev/null)" = ${quotePosixShell(owner.token)} ] || exit ${INSTALL_LOCK_FENCE_EXIT_CODE};`
  if (!conn.withCommandFence) {
    throw new Error('The local install transport cannot fence publication.')
  }
  return conn.withCommandFence(`${gate} ${check}`)
}

export async function referenceLocalNodeRuntime(options: {
  conn: OrcadHostTransport
  ownerConn: OrcadHostTransport
  host: RemoteHostPlatform
  source: string
  slot: string
  target: NodeRuntimeTarget
  sha256: string
  requireSourceMarker: boolean
  token: string
  model: RemoteInstallModel
  signal?: AbortSignal
}): Promise<void> {
  const { conn, ownerConn, host, source, slot, target, sha256, token, model, signal } = options
  const runtime = remoteNodeRuntimeDir(host, slot, target, sha256)
  const marker = ORCAD_NODE_RUNTIME_MARKER_FILENAME
  const sourceReference = await readFile(join(source, marker), 'utf8').catch(
    (error: NodeJS.ErrnoException) => {
      if (options.requireSourceMarker || error.code !== 'ENOENT') {
        throw error
      }
      return sha256
    }
  )
  if (sourceReference.trim() !== sha256) {
    throw new Error('The local Orca bundle runtime reference does not match its Node digest.')
  }
  const reference = quotePosixShell(join(slot, marker))
  const temporary = quotePosixShell(join(slot, `${marker}.${token}`))
  const complete = quotePosixShell(join(slot, model.installCompleteFilename))
  const probe = probeRemoteInstallCompleteCommand(host, slot, [
    ...model.requiredArtifacts(host),
    marker,
    model.installCompleteFilename
  ])
  const digest = quotePosixShell(sha256)
  await withRuntimeStoreLock(
    conn,
    host,
    remoteDirname(runtime, host),
    async () => {
      // The existing runtime inventory reads references even in incomplete slots.
      await execCommand(
        ownerConn,
        [
          `if [ "$( ${probe} )" = OK ]; then`,
          `stored=$(cat ${reference} 2>/dev/null) || stored=;`,
          `if [ "$stored" != ${digest} ]; then`,
          'case "$stored" in ""|*[!0-9a-f]*) stored=unreadable-or-invalid;; esac;',
          '[ "${#stored}" -eq 64 ] || stored=unreadable-or-invalid;',
          `printf 'Complete Orca slot %s pins Node digest %s rather than candidate %s.\\n' ${quotePosixShell(slot)} "$stored" ${digest} >&2; exit 1;`,
          `fi; else rm -f -- ${complete} || exit 1; fi;`,
          `umask 077; printf '%s\\n' ${digest} > ${temporary} && mv -fT -- ${temporary} ${reference}`
        ].join(' '),
        { signal }
      )
    },
    signal
  )
}

async function lockUploadDescriptor(
  handle: FileHandle,
  purpose: string,
  wait: true | 'publication',
  signal?: AbortSignal
) {
  const locked = await runProcess({
    program: 'sh',
    args: ['-c', lockLocalInstallDescriptor(3, 'exit 1', 'exit 1', wait)],
    stdio: ['ignore', 'pipe', 'pipe', handle.fd],
    launch: () => null,
    detached: true,
    terminationBarrier: 'wait-for-posix-group',
    signal
  })
  signal?.throwIfAborted()
  if (locked.code !== 0) {
    throw new Error(`Could not lock the ${purpose} on the install filesystem.`)
  }
}

async function lockLocalUpload(slot: string, marker: string, signal?: AbortSignal) {
  const gate = await open(join(dirname(slot), LOCAL_INSTALL_GATE_FILENAME), 'r+')
  try {
    // Exclude the sweep until the new marker has a confirmed writer lock.
    await lockUploadDescriptor(gate, 'local server staging gate', 'publication', signal)
    const lease = await open(marker, 'wx+', 0o600)
    try {
      await lockUploadDescriptor(lease, 'private local server upload stage', true, signal)
      return lease
    } catch (error) {
      await rm(marker, { force: true }).catch(() => undefined)
      await lease.close()
      throw error
    }
  } finally {
    await gate.close()
  }
}

export async function publishLocalOrcadInstall(options: {
  conn: OrcadHostTransport
  host: RemoteHostPlatform
  source: string
  slot: string
  target: NodeRuntimeTarget
  model: RemoteInstallModel
  version: string
  standalone: boolean
  skipExecutableChmod?: boolean
  pinnedNodeSha256?: string
  signal?: AbortSignal
}): Promise<void> {
  const { conn, host, source, slot, target, model, version, standalone, pinnedNodeSha256, signal } =
    options
  await clearLocalInstallMarker(conn, host, source, slot, model.installCompleteFilename, signal)
  // Keep private copies beside the slot so replacing a stale slot cannot redirect their writes.
  const stage = join(dirname(slot), ORCAD_LOCAL_UPLOAD_DIR, `.local-upload-${randomUUID()}`)
  const marker = `${stage}.owner`
  const lease = await lockLocalUpload(slot, marker, signal)
  let unconfirmed = false
  try {
    await execCommand(
      conn,
      `[ -f ${quotePosixShell(marker)} ] && mkdir -m 700 -- ${quotePosixShell(stage)}`,
      { signal }
    )
    // A displaced generation can finish its private writes, but cannot publish them.
    await uploadRemoteInstallDirectory(conn, source, stage, host, { signal })
    if (!options.skipExecutableChmod) {
      await execCommand(conn, executablePermissionsCommand(host, stage, target, standalone), {
        signal
      })
    }
    await writeRemoteInstallFile(conn, host, join(stage, model.versionFilename), version, {
      signal
    })
    if (pinnedNodeSha256 !== undefined) {
      await writeFile(join(stage, ORCAD_NODE_RUNTIME_MARKER_FILENAME), `${pinnedNodeSha256}\n`, {
        flag: 'wx',
        signal
      }).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== 'EEXIST') {
          throw error
        }
      })
    }
    await verifyLocalInstallArtifacts(conn, host, stage, model, signal)
    const runtimeMarker = quotePosixShell(ORCAD_NODE_RUNTIME_MARKER_FILENAME)
    await execCommand(
      conn,
      [
        `stage=${quotePosixShell(stage)}; slot=${quotePosixShell(slot)};`,
        `[ ! -e "$stage"/${RELAY_INSTALL_LOCK_NAME} ] && [ ! -L "$stage"/${RELAY_INSTALL_LOCK_NAME} ] || exit 1;`,
        ...(pinnedNodeSha256 !== undefined
          ? [`rm -f -- "$stage"/${runtimeMarker} || exit 1;`]
          : []),
        'for entry in "$stage"/* "$stage"/.[!.]* "$stage"/..?*; do',
        '  [ -e "$entry" ] || [ -L "$entry" ] || continue;',
        '  name=${entry##*/}; case "$name" in .local-upload-*) exit 1;; esac;',
        '  rm -rf -- "$slot/$name" && mv -T -- "$entry" "$slot/$name" || exit 1;',
        'done;',
        `: > "$slot"/${quotePosixShell(model.installCompleteFilename)}`
      ].join(' '),
      { signal }
    )
  } catch (error) {
    unconfirmed = isUnconfirmedSshCommandTermination(error)
    throw error
  } finally {
    try {
      if (!unconfirmed) {
        await rm(stage, { recursive: true, force: true })
        await rm(marker, { force: true })
      }
    } finally {
      await lease.close()
    }
  }
}
