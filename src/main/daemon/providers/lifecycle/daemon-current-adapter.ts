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
  dropReadoptedSurvivor,
  emitPendingDeaths,
  getDeathTracker,
  incarnationFromHandle,
  incarnationFromIdentity,
  markKeyRetired,
  recordPendingDeath,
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

/** Mark an incarnation retired once a user-initiated restart proves it stopped the daemon. */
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
  tracker.pending = tracker.pending.filter((item) => !sameObservedIncarnation(item, retired))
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
      dropReadoptedSurvivor(tracker, nextHandle, nextInc)
      if (!isShutdownOrAborted(launchSignal)) {
        emitPendingDeaths(tracker)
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
    recordPendingDeath(tracker, selectActiveIncarnation(handleInc, authInc, tracker))
    spawner.resetHandle()

    try {
      await spawner.ensureRunning()
    } catch (error) {
      if (!(error instanceof DaemonCrashLoopError) && !isShutdownOrAborted(launchSignal, error)) {
        emitPendingDeaths(tracker)
      }
      throw error
    }

    const nextHandle = spawner.getHandle()
    const release = takeDaemonAdoptionLeaseRelease(nextHandle)
    const nextInc = incarnationFromHandle(nextHandle)
    dropReadoptedSurvivor(tracker, nextHandle, nextInc)
    if (!isShutdownOrAborted(launchSignal)) {
      emitPendingDeaths(tracker)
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
