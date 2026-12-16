/** Reuse probing, opportunistic orphan-stage sweeping, and lock-release tracking for staged remote orcad installs. */
import type { NodeRuntimeTarget } from '../../../shared/node-runtime/node-runtime-pin'
import {
  execCommand,
  isSshCommandExitError,
  isUnconfirmedSshCommandTermination
} from '../../ssh/remote-exec/remote-exec-command'
import type { RemoteHostPlatform } from '../../ssh/remote-host/ssh-remote-platform'
import {
  forgetAbandonedInstallLock,
  markAbandonedInstallLock
} from '../activation/orcad-abandoned-install-locks'
import type { OrcadHostTransport } from './orcad-host-transport'
import { cachedOrcadSlotInstalled } from './orcad-remote-install-cached-probe'
import { sweepReusedLocalInstall, type OrcadLocalInstallOptions } from './orcad-install-artifacts'
import {
  hasOrphanRemotePosixStagesCommand,
  sweepLockedRemotePosixStagesCommand
} from './orcad-remote-stage-commands'
import { REMOTE_INSTALL_TIMEOUT_MS } from './remote-deploy-timing'
import { acquireInstallLock, type InstallLockWait } from './remote-install-lock'
import type { InstallLockOwnerFile } from './remote-install-lock-commands'
import { INSTALL_LOCK_FENCE_EXIT_CODE } from './remote-install-lock-holder-commands'
import type { InstallLockHolder } from './remote-install-lock-holder'
import type { RemoteInstallModel } from './remote-install-model'
import { abandonInstall, isRemoteInstallComplete } from './remote-versioned-install'

export type InstallOrcadBundleOptions = {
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
} & OrcadLocalInstallOptions

/** Check whether a completed remote POSIX slot still holds orphaned `.stage-*` directories that need locked cleanup. */
export async function hasOrphanRemotePosixStages(
  conn: OrcadHostTransport,
  host: RemoteHostPlatform,
  remoteDir: string,
  signal?: AbortSignal
): Promise<boolean> {
  if (host.os === 'win32') {
    return false
  }
  try {
    const out = await execCommand(conn, hasOrphanRemotePosixStagesCommand(remoteDir), { signal })
    return out.trim().split(/\r?\n/u).at(-1)?.trim() === 'FOUND'
  } catch (error) {
    if (signal?.aborted || isUnconfirmedSshCommandTermination(error)) {
      throw error
    }
    return false
  }
}

/** Check the cached-slot fast path and whether orphaned stages require an opportunistic sweep. */
export async function checkCachedSlotReuseBeforeLock(
  options: InstallOrcadBundleOptions,
  remoteDir: string,
  isStandaloneSlot: boolean,
  signal?: AbortSignal
): Promise<'reused' | 'sweep-only' | 'continue'> {
  if (
    options.conn.cleanupTransport ||
    isStandaloneSlot ||
    !options.recordedNodeRuntimeProbe ||
    options.requiredArtifacts ||
    !(await cachedOrcadSlotInstalled(options, remoteDir))
  ) {
    return 'continue'
  }
  return (await hasOrphanRemotePosixStages(options.conn, options.host, remoteDir, signal))
    ? 'sweep-only'
    : 'reused'
}

/** Decide whether a pre-lock completed remote slot can be reused immediately or needs an opportunistic orphan-stage sweep. */
export async function checkCompleteSlotReuseBeforeLock(options: {
  conn: OrcadHostTransport
  host: RemoteHostPlatform
  remoteDir: string
  installModel: RemoteInstallModel
  isLocalSlot: boolean
  signal?: AbortSignal
}): Promise<'reused' | 'sweep-only' | 'install'> {
  if (
    !(await isRemoteInstallComplete(
      options.conn,
      options.installModel,
      options.remoteDir,
      options.host,
      { signal: options.signal }
    ))
  ) {
    return 'install'
  }
  if (options.isLocalSlot) {
    await sweepReusedLocalInstall(options.conn, options.host, options.remoteDir, options.signal)
    return 'reused'
  }
  return (await hasOrphanRemotePosixStages(
    options.conn,
    options.host,
    options.remoteDir,
    options.signal
  ))
    ? 'sweep-only'
    : 'reused'
}

/** Sweep orphaned install stages when reusing a completed slot while the caller already holds `.install-lock`. */
export async function sweepLockedReusedSlotInstall(
  conn: OrcadHostTransport,
  host: RemoteHostPlatform,
  remoteDir: string,
  installCompleteFilename: string,
  isLocalSlot: boolean,
  owner: InstallLockOwnerFile,
  signal?: AbortSignal
): Promise<void> {
  if (isLocalSlot) {
    await sweepReusedLocalInstall(conn, host, remoteDir, signal)
    return
  }
  if (host.os === 'win32') {
    return
  }
  try {
    await execCommand(
      conn,
      sweepLockedRemotePosixStagesCommand(remoteDir, installCompleteFilename, owner),
      { signal, timeoutMs: REMOTE_INSTALL_TIMEOUT_MS }
    )
  } catch (error) {
    if (
      signal?.aborted ||
      isUnconfirmedSshCommandTermination(error) ||
      (isSshCommandExitError(error) && error.exitCode === INSTALL_LOCK_FENCE_EXIT_CODE)
    ) {
      throw error
    }
  }
}

/** Acquire the install lock, falling back to 'reused' only when an opportunistic orphan-sweep lock is busy and the slot is still complete. */
export async function acquireInstallLockOrReuse(options: {
  conn: OrcadHostTransport
  probeConn: OrcadHostTransport
  remoteDir: string
  host: RemoteHostPlatform
  installModel: RemoteInstallModel
  lockOptions: Parameters<typeof acquireInstallLock>[3] & {
    onWait?: (wait: InstallLockWait) => void
  }
  reuseOnlySweep: boolean
  signal?: AbortSignal
  onLockState: (preserveInstallLock: boolean) => void
}): Promise<'acquired-for-sweep' | 'acquired-for-install' | 'reused'> {
  if (!options.reuseOnlySweep) {
    await acquireInstallLock(options.conn, options.remoteDir, options.host, options.lockOptions)
    options.onLockState(false)
    return 'acquired-for-install'
  }
  try {
    await acquireInstallLock(options.conn, options.remoteDir, options.host, {
      ...options.lockOptions,
      waitTimeoutMs: 0,
      waitThroughStaleTakeover: false,
      onWait: undefined
    })
    options.onLockState(false)
    return 'acquired-for-sweep'
  } catch (error) {
    if (options.signal?.aborted || isUnconfirmedSshCommandTermination(error)) {
      throw error
    }
    options.onLockState(false)
    if (
      await isRemoteInstallComplete(
        options.probeConn,
        options.installModel,
        options.remoteDir,
        options.host,
        { signal: options.signal }
      )
    ) {
      return 'reused'
    }
    options.onLockState(true)
    await acquireInstallLock(options.conn, options.remoteDir, options.host, options.lockOptions)
    options.onLockState(false)
    return 'acquired-for-install'
  }
}

/** Returns true when this attempt's lock is no longer held remotely and its token can be forgotten. */
export async function releaseInstallLockAfterAttempt(options: {
  conn: OrcadHostTransport
  cleanupConn?: OrcadHostTransport
  remoteDir: string
  host: RemoteHostPlatform
  owner: InstallLockOwnerFile
  releaseGate?: string
  holder: InstallLockHolder | null
  takenOver: boolean
  preserveInstallLock: boolean
  promotionStarted: boolean
}): Promise<boolean> {
  const { token } = options.owner
  if (options.takenOver) {
    forgetAbandonedInstallLock(token)
    return true
  }
  if (options.preserveInstallLock) {
    // Unconfirmed remote termination keeps the normal stale-lock / dead-PID window so live remote work cannot race.
    return false
  }
  options.holder?.release()
  const released = await abandonInstall(
    options.cleanupConn ?? options.conn,
    options.remoteDir,
    options.host,
    options.owner,
    options.releaseGate
  )
  if (released) {
    forgetAbandonedInstallLock(token)
    return true
  }
  if (
    !options.cleanupConn &&
    !options.releaseGate &&
    options.host.os !== 'win32' &&
    !options.promotionStarted
  ) {
    // All writes stayed isolated inside .stage-<token>, never entered promotion, and have no flock release gate.
    markAbandonedInstallLock(token)
  }
  return false
}
