import { randomUUID } from 'node:crypto'
import { access } from 'node:fs/promises'
import { join } from 'node:path'
import { orcadStandaloneExecutable } from '../../../shared/remote-runtime/orcad-distribution/orcad-standalone-executable'
import type { NodeRuntimeTarget } from '../../../shared/node-runtime/node-runtime-pin'
import { ensureRemoteOrcadNodeRuntime } from './orcad-remote-node-runtime'
import { recordedRemoteNodeRuntimeProbeCommand } from './orcad-remote-node-runtime-recorded-probe'
import { cachedOrcadSlotInstalled } from './orcad-remote-install-cached-probe'
import {
  execCommand,
  isSshCommandExitError,
  isUnconfirmedSshCommandTermination
} from '../../ssh/remote-exec/remote-exec-command'
import type { OrcadHostTransport } from './orcad-host-transport'
import { joinRemotePath, type RemoteHostPlatform } from '../../ssh/remote-host/ssh-remote-platform'
import { ORCAD_INSTALL_MODEL, ORCAD_STANDALONE_INSTALL_MODEL } from './remote-install-model'
import { acquireInstallLock, type InstallLockWait } from './remote-install-lock'
import {
  INSTALL_LOCK_FENCE_EXIT_CODE,
  installLockFenceStatement,
  installLockReleaseGate
} from './remote-install-lock-holder-commands'
import { startInstallLockHolder, type InstallLockHolder } from './remote-install-lock-holder'
import { RELAY_INSTALL_LOCK_NAME } from '../../../shared/remote-runtime/relay/relay-install-lock-name'
import { ORCAD_FENCE_OWNER_FILENAME } from '../activation/orcad-activation-fence-scope'
import { forgetHeldOrcadFence, rememberHeldOrcadFence } from '../activation/orcad-held-fence-tokens'
import { exitedOwnLockProof } from '../activation/orcad-exited-own-lock'
import { orcadWindowsBaseDir } from './orcad-remote-windows-node'
import { uploadRemoteInstallDirectory, writeRemoteInstallFile } from './remote-install-transfers'
import {
  clearLocalInstallMarker,
  executablePermissionsCommand,
  verifyLocalInstallArtifacts,
  type OrcadLocalInstallOptions
} from './orcad-install-artifacts'
import { combineInstallSignals } from './remote-install-transport'
import {
  abandonInstall,
  finalizeInstall,
  isRemoteInstallComplete
} from './remote-versioned-install'

export async function installOrcadBundle(
  options: {
    conn: OrcadHostTransport
    host: RemoteHostPlatform
    localOrcadDir: string
    target: NodeRuntimeTarget
    /** Lazily acquire verified runtime bytes only if the host needs them. */
    nodeRuntimeArchive: () => Promise<string>
    /** Offline archive location named when downloads fail. */
    nodeRuntimeOfflineArchivePath?: string
    /** Per-source connect budget for the host's own download fallback. */
    nodeRuntimeHostConnectTimeoutSeconds?: number
    /** WSL opt-in: reuse a matching stat signature previously hashed to this pin. */
    recordedNodeRuntimeProbe?: boolean
    /** WSL opt-in: wait through to stale takeover instead of giving up at the step timeout. */
    localWslHost?: boolean
    /** Another holder keeps the install lock: called at each recheck, then with null once taken. */
    onInstallLockWait?: (wait: InstallLockWait | null) => void
    signal?: AbortSignal
  } & OrcadLocalInstallOptions,
  fullVersion: string,
  remoteDir: string
): Promise<'uploaded' | 'reused'> {
  const cleanupConn = options.conn.cleanupTransport
  const operationSignal = combineInstallSignals(options.conn.operationSignal, options.signal)
  if (options.recordedNodeRuntimeProbe && (await cachedOrcadSlotInstalled(options, remoteDir))) {
    return 'reused'
  }
  const isStandaloneSlot = await access(
    join(options.localOrcadDir, orcadStandaloneExecutable(options.target))
  ).then(
    () => true,
    () => false
  )
  if (!isStandaloneSlot) {
    // Existing Node slot bytes are unusable without their referenced runtime.
    await ensureRemoteOrcadNodeRuntime({
      conn: options.conn,
      host: options.host,
      slotDir: remoteDir,
      target: options.target,
      archivePath: options.nodeRuntimeArchive,
      offlineArchivePath: options.nodeRuntimeOfflineArchivePath,
      hostConnectTimeoutSeconds: options.nodeRuntimeHostConnectTimeoutSeconds,
      bundledNodeExecutablePath: options.bundledNodeExecutablePath,
      expectedNodeSha256: options.expectedNodeSha256,
      expectedNodeVersion: options.expectedNodeVersion,
      signal: operationSignal,
      ...(options.recordedNodeRuntimeProbe
        ? { posixProbeCommand: recordedRemoteNodeRuntimeProbeCommand }
        : {})
    })
  }
  const slotModel = isStandaloneSlot ? ORCAD_STANDALONE_INSTALL_MODEL : ORCAD_INSTALL_MODEL
  const requiredArtifacts = options.requiredArtifacts
  const installModel = requiredArtifacts
    ? { ...slotModel, requiredArtifacts: () => [...requiredArtifacts] }
    : slotModel
  if (
    await isRemoteInstallComplete(options.conn, installModel, remoteDir, options.host, {
      signal: operationSignal
    })
  ) {
    return 'reused'
  }
  // Persist the token so a relaunch can prove ownership of an interrupted upload lock.
  const token = randomUUID()
  const owner = { fileName: ORCAD_FENCE_OWNER_FILENAME, token }
  rememberHeldOrcadFence(token)
  let waited = false
  const lockOptions = {
    signal: operationSignal,
    owner,
    // SFTP uploads and chmod leave no host workload after this client exits.
    exitedOwner: exitedOwnLockProof(options, {
      baseDir: orcadWindowsBaseDir(options.host, remoteDir),
      guardsStateMutation: false
    }),
    // SSH keeps its bounded wait: a slow live upload elsewhere never refreshes the lock's age.
    ...(options.localWslHost
      ? {
          probeExitedHolder: true,
          waitThroughStaleTakeover: true,
          onWait: (wait: InstallLockWait) => {
            waited = true
            options.onInstallLockWait?.(wait)
          }
        }
      : {})
  }
  // A lost remote acquisition reply can still leave a lock with our token.
  let preserveInstallLock = !cleanupConn
  let holder: InstallLockHolder | null = null
  let conn: OrcadHostTransport = options.conn
  let signal = operationSignal
  let releaseGate: string | undefined
  let holderLost: AbortSignal | undefined
  let takenOver = false
  try {
    await acquireInstallLock(options.conn, remoteDir, options.host, lockOptions)
    preserveInstallLock = false
    if (waited) {
      options.onInstallLockWait?.(null)
    }
    const held = await holdInstallLock(options, remoteDir, owner)
    if (held) {
      ;({ holder, conn, signal, releaseGate, holderLost } = held)
    }
    // A sibling may have completed deployment while this client waited for the lock.
    if (
      await isRemoteInstallComplete(conn, installModel, remoteDir, options.host, {
        signal
      })
    ) {
      return 'reused'
    }
    if (cleanupConn) {
      await clearLocalInstallMarker(
        conn,
        options.host,
        options.localOrcadDir,
        remoteDir,
        installModel.installCompleteFilename,
        signal
      )
    }
    await uploadRemoteInstallDirectory(conn, options.localOrcadDir, remoteDir, options.host, {
      signal
    })
    if (options.host.os !== 'win32' && !options.skipExecutableChmod) {
      await execCommand(
        conn,
        executablePermissionsCommand(options.host, remoteDir, options.target, isStandaloneSlot),
        {
          wrapCommand: options.host.commandDialect !== 'powershell',
          signal
        }
      )
    }
    await writeRemoteInstallFile(
      conn,
      options.host,
      joinRemotePath(options.host, remoteDir, ORCAD_INSTALL_MODEL.versionFilename),
      fullVersion,
      { signal }
    )
    if (cleanupConn) {
      await verifyLocalInstallArtifacts(conn, options.host, remoteDir, installModel, signal)
    }
    await finalizeInstall(conn, remoteDir, options.host, { signal, releaseLock: false })
    return 'uploaded'
  } catch (error) {
    preserveInstallLock ||= isUnconfirmedSshCommandTermination(error)
    if (
      releaseGate !== undefined &&
      isSshCommandExitError(error) &&
      error.exitCode === INSTALL_LOCK_FENCE_EXIT_CODE
    ) {
      takenOver = true
      throw new OrcadInstallTakenOverError(error)
    }
    // Transports replace an abort's reason with a generic cancel; name the real one, but keep a
    // more specific failure (such as the distro being terminated).
    if (
      holderLost?.aborted &&
      !options.signal?.aborted &&
      (error === holderLost.reason || (error instanceof Error && error.name === 'AbortError'))
    ) {
      throw new OrcadInstallHolderLostError(error)
    }
    throw error
  } finally {
    try {
      if (takenOver) {
        // The lock is the successor's now; nothing of ours is left to remove.
        forgetHeldOrcadFence(token)
      } else if (!preserveInstallLock) {
        // The gate waits on the holder's lock too, so release the holder first.
        holder?.release()
        // Retain ownership proof if interrupted cleanup cannot confirm lock removal.
        // Token-checked: a cleanup that runs after a takeover leaves the successor's lock alone.
        if (
          await abandonInstall(
            cleanupConn ?? options.conn,
            remoteDir,
            options.host,
            owner,
            releaseGate
          )
        ) {
          forgetHeldOrcadFence(token)
        }
      }
    } finally {
      // A lock left behind is reclaimable once its last fenced command ends.
      holder?.release()
    }
  }
}

/** A fenced install command found another Orca window now owns the install lock. */
export class OrcadInstallTakenOverError extends Error {
  constructor(cause: unknown) {
    super(
      'Another Orca window took over installing the Orca server in this distro, so this window stopped its own install. Try connecting again.',
      { cause }
    )
    this.name = 'OrcadInstallTakenOverError'
  }
}

/** The guest process holding this install's lock exited mid-install. */
export class OrcadInstallHolderLostError extends Error {
  constructor(cause: unknown) {
    super(
      'Orca lost track of its own install in this distro, so it stopped. Try connecting again.',
      { cause }
    )
    this.name = 'OrcadInstallHolderLostError'
  }
}

/** WSL: back the lock with a guest kernel lock so a contender can prove this install gone, and
 * fence every install command on it. Null keeps today's unbacked lock. */
async function holdInstallLock(
  options: {
    conn: OrcadHostTransport
    host: RemoteHostPlatform
    localWslHost?: boolean
    signal?: AbortSignal
  },
  remoteDir: string,
  owner: { fileName: string; token: string }
): Promise<{
  holder: InstallLockHolder | null
  conn: OrcadHostTransport
  signal: AbortSignal | undefined
  releaseGate: string
  holderLost?: AbortSignal
} | null> {
  const withFence = options.conn.withCommandFence
  if (!options.localWslHost || !withFence || options.host.os === 'win32') {
    return null
  }
  const lockDir = joinRemotePath(options.host, remoteDir, RELAY_INSTALL_LOCK_NAME)
  const started = await startInstallLockHolder(options.conn, lockDir, owner, options.signal)
  const fenced = {
    conn: withFence.call(options.conn, installLockFenceStatement(lockDir, owner)),
    releaseGate: installLockReleaseGate(lockDir, owner)
  }
  const { holder } = started
  if (!holder) {
    // No confirmed holder: the lock keeps the age rules, and the fence still catches a takeover.
    return started.fenceable ? { ...fenced, holder: null, signal: options.signal } : null
  }
  // A holder lost mid-install ends this install: its lock is now reclaimable.
  const lost = new AbortController()
  void holder.lost.then(() => lost.abort(new Error('The install lock holder exited.')))
  return {
    ...fenced,
    holder,
    holderLost: lost.signal,
    signal: options.signal ? AbortSignal.any([options.signal, lost.signal]) : lost.signal
  }
}
