/** Share orcad's profile lock to prevent concurrent desktop/serve writers; Electron's own instance lock cannot fence plain Node. */
import {
  ownProfileIndexInThisProcess,
  releaseProfileIndexInThisProcess
} from '../../orca-profiles/profile-index-store'
import { acquireOrcadInstanceLock } from '../../orcad/instance-lock/orcad-instance-lock'
import type { OrcadInstanceLock } from '../../orcad/instance-lock/orcad-instance-lock-hold'
import { OrcadInstanceLockError } from '../../orcad/instance-lock/orcad-data-root-privacy'
import {
  writeStartupDiagnosticLine,
  type StartupDiagnosticSink
} from '../../diagnostics/startup-diagnostics'

export type DesktopProfileLockResult =
  | { state: 'acquired'; lock: OrcadInstanceLock }
  | { state: 'held'; message: string }
  /** Unrelated lock failures preserve legacy desktop startup. */
  | { state: 'unavailable' }

let telemetryLockOwnerPath: string | null = null
const telemetryOwnerLostListeners = new Set<() => void>()

export const isDesktopProfileTelemetryOwner = (): boolean => telemetryLockOwnerPath !== null

function onDesktopProfileTelemetryOwnerLost(listener: () => void): () => void {
  telemetryOwnerLostListeners.add(listener)
  return () => {
    telemetryOwnerLostListeners.delete(listener)
  }
}

function clearDesktopProfileTelemetryOwner(expectedPath?: string): void {
  if (
    telemetryLockOwnerPath === null ||
    (expectedPath !== undefined && telemetryLockOwnerPath !== expectedPath)
  ) {
    return
  }
  telemetryLockOwnerPath = null
  for (const listener of telemetryOwnerLostListeners) {
    try {
      listener()
    } catch {}
  }
}

export function setDesktopProfileTelemetryOwner(userDataPath: string | null): void {
  if (userDataPath === null) {
    clearDesktopProfileTelemetryOwner()
    return
  }
  telemetryLockOwnerPath = userDataPath
}

/** Grants profile telemetry ownership once per ready incarnation and revokes it over the same ordered pipe. */
export function createBackendProfileTelemetryOwnerSync(
  sendOwner: (owned: boolean) => void,
  lock: {
    isOwner: () => boolean
    onOwnerLost: (listener: () => void) => () => void
  } = {
    isOwner: isDesktopProfileTelemetryOwner,
    onOwnerLost: onDesktopProfileTelemetryOwnerLost
  }
): {
  onConnectionChanged(connected: boolean, incarnation?: string | null): void
  dispose(): void
} {
  let disposed = false
  let currentIncarnation: string | null = null
  let grantedIncarnation: string | null = null
  let revokedIncarnation: string | null = null

  const grantIfReady = (): void => {
    if (
      disposed ||
      !currentIncarnation ||
      !lock.isOwner() ||
      grantedIncarnation === currentIncarnation
    ) {
      return
    }
    grantedIncarnation = currentIncarnation
    sendOwner(true)
  }

  const revokeIfGranted = (): void => {
    if (
      disposed ||
      !currentIncarnation ||
      grantedIncarnation !== currentIncarnation ||
      revokedIncarnation === currentIncarnation
    ) {
      return
    }
    revokedIncarnation = currentIncarnation
    sendOwner(false)
  }

  const unsubscribe = lock.onOwnerLost(revokeIfGranted)

  return {
    onConnectionChanged(connected: boolean, incarnation?: string | null): void {
      currentIncarnation = connected ? (incarnation ?? 'connected') : null
      grantIfReady()
    },
    dispose(): void {
      disposed = true
      currentIncarnation = null
      unsubscribe()
    }
  }
}

export function acquireDesktopProfileInstanceLock(
  userDataPath: string,
  acquire: typeof acquireOrcadInstanceLock = acquireOrcadInstanceLock,
  write?: StartupDiagnosticSink
): DesktopProfileLockResult {
  try {
    const lock = acquire(userDataPath, {
      role: 'desktop',
      onExclusivityLost: () => {
        clearDesktopProfileTelemetryOwner(userDataPath)
        releaseProfileIndexInThisProcess()
      }
    })
    // Best effort: a lock left by a dead pid is reclaimed on the next start anyway.
    process.once('exit', () => lock.release())
    ownProfileIndexInThisProcess(userDataPath)
    return { state: 'acquired', lock }
  } catch (error) {
    // A holder this machine cannot judge may still be running: refusing keeps one writer.
    if (
      error instanceof OrcadInstanceLockError &&
      (error.code === 'orcad_instance_lock_held' ||
        error.code === 'orcad_instance_lock_holder_unverifiable')
    ) {
      writeStartupDiagnosticLine(`[single-instance] ${error.message}`, write)
      return { state: 'held', message: error.message }
    }
    // Only live or unverifiable holders block startup; unrelated acquisition errors preserve legacy behavior.
    console.warn('[single-instance] Could not take the shared profile lock:', error)
    return { state: 'unavailable' }
  }
}
