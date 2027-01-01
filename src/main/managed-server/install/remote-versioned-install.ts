// Immutable version directories keep running daemons from serving clients with overwritten code.

import { join } from 'node:path'
import { readFile } from 'node:fs/promises'
import type { RemoteInstallTransport } from './remote-install-transport'
import { execHostCommand } from '../../ssh/remote-exec/remote-host-exec'
import { isUnconfirmedSshCommandTermination } from '../../ssh/remote-exec/remote-exec-command'
import { RELAY_INSTALL_LOCK_NAME } from '#shared/remote-runtime/relay/relay-install-lock-name'
import { RELAY_REMOTE_DIR } from './remote-install-root'
import { remoteInstallDirName, type RemoteInstallModel } from './remote-install-model'
import {
  completeProbeSucceeded,
  probeRemoteInstallCompleteCommands
} from './upload/remote-install-completeness-command'
import { removeOwnedInstallLockCommand } from './install-lock/remote-install-lock-owner-commands'
import type { InstallLockOwnerFile } from './install-lock/remote-install-lock-commands'
import {
  removeRemoteTreeCommand,
  writeRemoteEmptyFileCommand
} from '../../ssh/remote-exec/ssh-remote-commands'
import {
  assertSafeRemotePathSegment,
  getRemoteHostPlatform,
  joinRemotePath,
  type RemoteHostPlatform,
  type RemotePathFlavor
} from '../../ssh/remote-host/ssh-remote-platform'
import { isSshSessionLimitError } from '../../ssh/connection/ssh-session-limit-error'
import { relayGcClaimPath } from './cleanup/remote-install-gc-claim'

const INSTALL_COMPLETE_NAME = '.install-complete'
const DEFAULT_REMOTE_HOST = getRemoteHostPlatform('linux-x64')

type RemoteInstallProbeOptions = {
  onStages?: () => void
  /** Pre-lock reuse: a held cleanup claim on the slot reads as incomplete, in the same exec. */
  checkGcClaim?: boolean
  rethrowSessionLimitErrors?: boolean
  signal?: AbortSignal
}

/** Reject missing versions instead of falling back to a path a stale-generation daemon may own. */
export async function readLocalFullVersion(localDir: string): Promise<string> {
  const versionFile = join(localDir, '.version')
  const raw = await readFile(versionFile, 'utf-8').catch((error: unknown) => {
    if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) {
      throw error
    }
    throw new Error(
      `Orca's local server build is missing its version marker at ${versionFile}. ` +
        `This usually indicates a packaging or build problem; reinstall Orca.`
    )
  })
  const v = raw.trim()
  if (!v) {
    throw new Error(
      `Orca's local server version marker at ${versionFile} is empty. ` +
        `This usually indicates a packaging or build problem; reinstall Orca.`
    )
  }
  return v
}

export function computeRemoteInstallDir(
  model: RemoteInstallModel,
  remoteHome: string,
  fullVersion: string,
  pathFlavor: RemotePathFlavor = 'posix'
): string {
  const host =
    pathFlavor === 'windows'
      ? getRemoteHostPlatform('win32-x64')
      : getRemoteHostPlatform('linux-x64')
  return joinRemotePath(
    host,
    remoteHome,
    ...remoteInstallDirSegments(model, fullVersion, pathFlavor)
  )
}

export async function isRemoteInstallComplete(
  conn: RemoteInstallTransport,
  model: RemoteInstallModel,
  remoteInstallDir: string,
  host: RemoteHostPlatform = DEFAULT_REMOTE_HOST,
  options?: RemoteInstallProbeOptions
): Promise<boolean> {
  try {
    const commands = probeRemoteInstallCompleteCommands(
      host,
      remoteInstallDir,
      [...model.requiredArtifacts(host), model.installCompleteFilename],
      Boolean(options?.onStages),
      options?.checkGcClaim ? relayGcClaimPath(remoteInstallDir) : undefined
    )
    for (const command of commands) {
      const probe = await execHostCommand(conn, host, command, { signal: options?.signal })
      if (!completeProbeSucceeded(probe, options?.onStages)) {
        return false
      }
    }
    return true
  } catch (err) {
    if (isUnconfirmedSshCommandTermination(err)) {
      throw err
    }
    options?.signal?.throwIfAborted()
    if (options?.rethrowSessionLimitErrors && isSshSessionLimitError(err)) {
      throw err
    }
    return false
  }
}

/** Deploy retains the lock through first launch so GC cannot move slots before liveness is visible. */
export async function finalizeInstall(
  conn: RemoteInstallTransport,
  remoteRelayDir: string,
  host: RemoteHostPlatform = DEFAULT_REMOTE_HOST,
  options?: { signal?: AbortSignal; releaseLock?: boolean }
): Promise<void> {
  const sentinel = joinRemotePath(host, remoteRelayDir, INSTALL_COMPLETE_NAME)
  const lock = joinRemotePath(host, remoteRelayDir, RELAY_INSTALL_LOCK_NAME)
  await execHostCommand(conn, host, writeRemoteEmptyFileCommand(host, sentinel), {
    signal: options?.signal
  })
  if (options?.releaseLock !== false) {
    await execHostCommand(conn, host, removeRemoteTreeCommand(host, lock), {
      signal: options?.signal
    }).catch((error) => {
      if (isUnconfirmedSshCommandTermination(error)) {
        throw error
      }
    })
  }
  options?.signal?.throwIfAborted()
}

/** Leave incomplete installs recoverable by the next deploy. */
export async function abandonInstall(
  conn: RemoteInstallTransport,
  remoteRelayDir: string,
  host: RemoteHostPlatform = DEFAULT_REMOTE_HOST,
  /** Remove only while the lock still names this owner, so a late cleanup spares a successor. */
  owner?: InstallLockOwnerFile,
  /** POSIX statement run first; it may end the command without removing the lock. */
  releaseGate?: string
): Promise<boolean> {
  const lock = joinRemotePath(host, remoteRelayDir, RELAY_INSTALL_LOCK_NAME)
  const remove = owner
    ? removeOwnedInstallLockCommand(host, lock, owner)
    : removeRemoteTreeCommand(host, lock)
  const command = releaseGate ? `${releaseGate} ${remove}` : remove
  return execHostCommand(conn, host, command).then(
    () => true,
    (error) => {
      if (isUnconfirmedSshCommandTermination(error)) {
        throw error
      }
      return false
    }
  )
}

// Shell and SFTP builders must share directory segments to prevent namespace drift.
function remoteInstallDirSegments(
  model: RemoteInstallModel,
  fullVersion: string,
  pathFlavor: RemotePathFlavor
): string[] {
  const segments = [RELAY_REMOTE_DIR, remoteInstallDirName(model, fullVersion)]
  for (const segment of segments) {
    assertSafeRemotePathSegment(segment, pathFlavor)
    // Versions reach logs; reject CR/LF to prevent forged diagnostic lines.
    if (segment.includes('\r') || segment.includes('\n')) {
      throw new Error(`Unsafe remote path segment: ${JSON.stringify(segment)}`)
    }
  }
  return segments
}
