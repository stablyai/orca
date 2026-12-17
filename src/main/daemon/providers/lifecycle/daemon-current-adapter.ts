import {
  getHostDaemonLaunchSignal,
  isHostStoppingOrShuttingDown
} from '../../../startup/quit/host-shutdown-state'
import { takeDaemonAdoptionLeaseRelease } from '../../launch/daemon-endpoint-adoption'
import { DaemonCrashLoopError } from '../../launch/daemon-respawn-throttle'
import {
  getDaemonPidPath,
  type DaemonConnectionInfo,
  type DaemonSpawner
} from '../../launch/daemon-spawner'
import type { DaemonEndpointIdentity } from '../../protocol/daemon-hello-protocol'
import { DaemonPtyAdapter } from '../adapter/daemon-pty-adapter'
import type { DaemonRespawnReason } from '../adapter/daemon-pty-adapter-options'
import {
  emitPendingDeath,
  getDeathTracker,
  incarnationFromHandle,
  incarnationFromIdentity,
  markKeyRetired,
  sameObservedIncarnation,
  selectActiveIncarnation
} from './daemon-death-tracker'
import { isDaemonRestartInFlight, LocalPtyProviderChangedError } from './daemon-restart-state'

function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === 'AbortError'
}

function isShutdownOrAborted(launchSignal: AbortSignal, error?: unknown): boolean {
  return (
    launchSignal.aborted ||
    isHostStoppingOrShuttingDown() ||
    (error !== undefined && isAbortError(error))
  )
}

/** Mark an incarnation retired after a user-initiated restart so stale auth cannot emit `died_respawn`. */
export function noteDaemonIncarnationRetiredByRestart(
  spawner: DaemonSpawner,
  identity: DaemonEndpointIdentity
): void {
  const tracker = getDeathTracker(spawner)
  const retired = incarnationFromIdentity(identity)
  if (!retired) {
    return
  }
  markKeyRetired(tracker, retired.key)
  if (tracker.pending && sameObservedIncarnation(tracker.pending, retired)) {
    tracker.pending = null
  }
}

export function createCurrentDaemonRespawnHandler(
  spawner: DaemonSpawner,
  getLastAuthenticatedIdentity?: () => DaemonEndpointIdentity | null
): (reason: DaemonRespawnReason) => Promise<(() => void) | undefined> {
  const tracker = getDeathTracker(spawner)

  return async (reason) => {
    if (isDaemonRestartInFlight()) {
      throw new LocalPtyProviderChangedError()
    }
    const launchSignal = getHostDaemonLaunchSignal()

    if (reason !== 'daemon_died') {
      const handleBefore = incarnationFromHandle(spawner.getHandle())
      const authBefore = incarnationFromIdentity(getLastAuthenticatedIdentity?.() ?? null)
      // Preserve the live handle if throttled so a subsequent death is still observed.
      await spawner.ensureRunning(undefined, undefined, undefined, {
        clearHandleOnAdmit: true,
        replaceReason: reason
      })
      const nextHandle = spawner.getHandle()
      const release = takeDaemonAdoptionLeaseRelease(nextHandle)
      const nextInc = incarnationFromHandle(nextHandle)
      if (tracker.pending) {
        const readoptedPending =
          nextHandle?.adopted === true &&
          nextInc !== null &&
          sameObservedIncarnation(nextInc, tracker.pending)
        if (readoptedPending) {
          tracker.pending = null
        } else if (!isShutdownOrAborted(launchSignal)) {
          emitPendingDeath(tracker)
        }
      }
      if (nextInc) {
        for (const prior of [handleBefore, authBefore]) {
          if (prior?.key && !sameObservedIncarnation(prior, nextInc)) {
            markKeyRetired(tracker, prior.key)
          }
        }
      }
      return release
    }

    const handleInc = incarnationFromHandle(spawner.getHandle())
    const authInc = incarnationFromIdentity(getLastAuthenticatedIdentity?.() ?? null)
    const active = selectActiveIncarnation(handleInc, authInc, tracker)
    if (active) {
      if (tracker.pending && active.key && tracker.pending.key !== active.key) {
        const priorKeys = [
          ...(tracker.pending.key ? [tracker.pending.key] : []),
          ...(tracker.pending.supersededKeys ?? [])
        ]
        tracker.pending = {
          ...active,
          supersededKeys: [...(active.supersededKeys ?? []), ...priorKeys]
        }
      } else if (!tracker.pending || (active.pid !== null && tracker.pending.pid === null)) {
        tracker.pending = active
      }
    }
    spawner.resetHandle()

    try {
      await spawner.ensureRunning()
    } catch (error) {
      if (!(error instanceof DaemonCrashLoopError) && !isShutdownOrAborted(launchSignal, error)) {
        emitPendingDeath(tracker)
      }
      throw error
    }

    const nextHandle = spawner.getHandle()
    const release = takeDaemonAdoptionLeaseRelease(nextHandle)
    const nextInc = incarnationFromHandle(nextHandle)
    const readoptedSameSurvivor =
      nextHandle?.adopted === true &&
      tracker.pending !== null &&
      nextInc !== null &&
      sameObservedIncarnation(nextInc, tracker.pending)
    if (readoptedSameSurvivor) {
      tracker.pending = null
    } else if (!isShutdownOrAborted(launchSignal)) {
      emitPendingDeath(tracker)
    }
    return release
  }
}

export function createCurrentDaemonAdapter(
  spawner: DaemonSpawner,
  info: DaemonConnectionInfo,
  runtimeDir: string,
  historyPath: string
): DaemonPtyAdapter {
  let adapter: DaemonPtyAdapter | null = null
  const respawn = createCurrentDaemonRespawnHandler(
    spawner,
    () => adapter?.getLastAuthenticatedDaemonIdentity() ?? null
  )
  adapter = new DaemonPtyAdapter({
    ...info,
    pidPath: getDaemonPidPath(runtimeDir),
    profileScope: runtimeDir,
    runtimeDir,
    packagedAppVersion: spawner.staleDaemonRecycleVersion,
    historyPath,
    respawn
  })
  return adapter
}
