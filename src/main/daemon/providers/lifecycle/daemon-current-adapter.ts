import {
  getHostDaemonLaunchSignal,
  isHostStoppingOrShuttingDown,
  pendingHostQuitVeto,
  pendingHostUninstallValidation
} from '../../../startup/quit/host-shutdown-state'
import { takeDaemonAdoptionLeaseRelease } from '../../launch/daemon-endpoint-adoption'
import { DaemonCrashLoopError } from '../../launch/daemon-respawn-throttle'
import {
  getDaemonPidPath,
  type DaemonConnectionInfo,
  type DaemonSpawner
} from '../../launch/daemon-spawner'
import type { DaemonPidOwner } from '../../endpoint/identity/daemon-endpoint-incarnation'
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
  retireProvenIncarnation,
  reviveObservedIncarnation,
  runSerializedRecovery,
  sameObservedIncarnation,
  selectActiveIncarnation,
  type DaemonDeathTracker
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

function flushOrDeferForVeto(tracker: DaemonDeathTracker, launchSignal: AbortSignal): void {
  if (!isShutdownOrAborted(launchSignal)) {
    emitPendingDeaths(tracker)
    return
  }
  const reversibleFence = pendingHostQuitVeto() ?? pendingHostUninstallValidation()
  if (!reversibleFence || tracker.pending.length === 0 || tracker.vetoFlushScheduled) {
    return
  }
  tracker.vetoFlushScheduled = true
  void reversibleFence.finally(() => {
    tracker.vetoFlushScheduled = false
    if (!isHostStoppingOrShuttingDown()) {
      emitPendingDeaths(tracker)
    }
  })
}

/** Mark an incarnation retired once a user-initiated restart proves it stopped the daemon. */
export function noteDaemonIncarnationRetiredByRestart(
  spawner: DaemonSpawner,
  identity: DaemonEndpointIdentity
): void {
  retireProvenIncarnation(getDeathTracker(spawner), identity)
}

/** Flush any pre-existing already-dead throttled incarnation once manual restart commits recovery. */
export function reconcilePendingDeathsOnRestartCommit(spawner: DaemonSpawner): void {
  const tracker = getDeathTracker(spawner)
  const nextInc = incarnationFromHandle(spawner.getHandle())
  reviveObservedIncarnation(tracker, nextInc)
  if (!isHostStoppingOrShuttingDown()) {
    emitPendingDeaths(tracker)
  }
}

export function createCurrentDaemonRespawnHandler(
  spawner: DaemonSpawner,
  getLastAuthenticatedIdentity?: () => DaemonEndpointIdentity | null
): (reason: DaemonRespawnReason) => Promise<(() => void) | undefined> {
  const tracker = getDeathTracker(spawner)
  const onIncumbentReplaced = (incumbent: DaemonPidOwner): void => {
    retireProvenIncarnation(tracker, incumbent)
  }

  return (reason) =>
    runSerializedRecovery(tracker, async () => {
      if (isDaemonRestartInFlight()) {
        throw new LocalPtyProviderChangedError()
      }
      const launchSignal = getHostDaemonLaunchSignal()

      if (reason !== 'daemon_died') {
        const handleBefore = incarnationFromHandle(spawner.getHandle())
        const authBefore = incarnationFromIdentity(getLastAuthenticatedIdentity?.() ?? null)
        let incumbentReplaced = false
        const trackReplaced = (incumbent: DaemonPidOwner): void => {
          incumbentReplaced = true
          onIncumbentReplaced(incumbent)
        }
        try {
          // Preserve the live handle if throttled so a subsequent death is still observed.
          await spawner.ensureRunning(undefined, undefined, undefined, {
            clearHandleOnAdmit: true,
            replaceReason: reason,
            onIncumbentReplaced: trackReplaced
          })
        } catch (error) {
          // If preflight failed before stopping handleBefore, retain it so a later death is not lost.
          if (
            !incumbentReplaced &&
            handleBefore &&
            !tracker.retiredKeys.has(handleBefore.key ?? '')
          ) {
            tracker.lastObservedLive = handleBefore
          }
          throw error
        }
        const nextHandle = spawner.getHandle()
        const release = takeDaemonAdoptionLeaseRelease(nextHandle)
        const nextInc = incarnationFromHandle(nextHandle)
        dropReadoptedSurvivor(tracker, nextHandle, nextInc)
        flushOrDeferForVeto(tracker, launchSignal)
        if (nextInc) {
          for (const prior of [handleBefore, authBefore]) {
            if (prior?.key && !sameObservedIncarnation(prior, nextInc)) {
              markKeyRetired(tracker, prior.key)
            }
          }
          reviveObservedIncarnation(tracker, nextInc)
        }
        return release
      }

      const handleInc = incarnationFromHandle(spawner.getHandle())
      const authInc = incarnationFromIdentity(getLastAuthenticatedIdentity?.() ?? null)
      recordPendingDeath(tracker, selectActiveIncarnation(handleInc, authInc, tracker))
      spawner.resetHandle()

      try {
        await spawner.ensureRunning(undefined, undefined, undefined, { onIncumbentReplaced })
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
      flushOrDeferForVeto(tracker, launchSignal)
      reviveObservedIncarnation(tracker, nextInc)
      return release
    })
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
