import {
  getHostDaemonLaunchSignal,
  isHostStoppingOrShuttingDown,
  pendingHostQuitVeto,
  pendingHostUninstallValidation
} from '../../../startup/quit/host-shutdown-state'
import type { DaemonPidOwner } from '../../endpoint/identity/daemon-endpoint-incarnation'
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
  markPendingEligibleForFlush,
  observeDirectAuthenticatedLive,
  recordPendingDeath,
  retireAttributedIncumbents,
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

function scheduleVetoFlush(tracker: DaemonDeathTracker): void {
  const reversibleFence = pendingHostQuitVeto() ?? pendingHostUninstallValidation()
  if (
    !reversibleFence ||
    tracker.vetoFlushScheduled ||
    !tracker.pending.some((item) => item.eligibleForFlush === true)
  ) {
    return
  }
  tracker.vetoFlushScheduled = true
  void reversibleFence.finally(() => {
    tracker.vetoFlushScheduled = false
    if (!isHostStoppingOrShuttingDown()) {
      emitPendingDeaths(tracker, { eligibleOnly: true })
    } else {
      // Another reversible fence (e.g. quit pending behind uninstall validation) may still be open.
      scheduleVetoFlush(tracker)
    }
  })
}

function flushOrDeferEligibleDeaths(tracker: DaemonDeathTracker): void {
  if (!isHostStoppingOrShuttingDown()) {
    emitPendingDeaths(tracker, { eligibleOnly: true })
    return
  }
  scheduleVetoFlush(tracker)
}

/** Mark an incarnation retired once a user-initiated restart proves it stopped the daemon. */
export function noteDaemonIncarnationRetiredByRestart(
  spawner: DaemonSpawner,
  identity: DaemonEndpointIdentity
): void {
  retireProvenIncarnation(getDeathTracker(spawner), identity)
}

/** Revive a daemon observed live on direct authenticated reconnect so future exits are never suppressed. */
export function noteDaemonIncarnationObservedLive(
  spawner: DaemonSpawner,
  identity: DaemonEndpointIdentity
): void {
  observeDirectAuthenticatedLive(getDeathTracker(spawner), identity)
}

/** Flush any pre-existing already-dead throttled incarnation once manual restart commits recovery. */
export function reconcilePendingDeathsOnRestartCommit(spawner: DaemonSpawner): void {
  const tracker = getDeathTracker(spawner)
  const nextInc = incarnationFromHandle(spawner.getHandle())
  reviveObservedIncarnation(tracker, nextInc)
  markPendingEligibleForFlush(tracker)
  flushOrDeferEligibleDeaths(tracker)
}

export function createCurrentDaemonRespawnHandler(
  spawner: DaemonSpawner,
  getLastAuthenticatedIdentity?: () => DaemonEndpointIdentity | null,
  isAdapterClosed?: () => boolean
): (reason: DaemonRespawnReason) => Promise<(() => void) | undefined> {
  const tracker = getDeathTracker(spawner)

  return (reason) => {
    const entryShutdownGen = spawner.getShutdownGeneration()
    const entryRecoverySeq = tracker.completedRecoverySeq
    const observedAtCall =
      reason === 'daemon_died'
        ? selectActiveIncarnation(
            incarnationFromHandle(spawner.getHandle()),
            incarnationFromIdentity(getLastAuthenticatedIdentity?.() ?? null),
            tracker
          )
        : null

    return runSerializedRecovery(tracker, async () => {
      if (spawner.getShutdownGeneration() !== entryShutdownGen || isAdapterClosed?.() === true) {
        throw new Error('Daemon respawn canceled during shutdown')
      }
      if (isDaemonRestartInFlight()) {
        throw new LocalPtyProviderChangedError()
      }
      const launchSignal = getHostDaemonLaunchSignal()

      if (reason !== 'daemon_died') {
        const handleBefore = incarnationFromHandle(spawner.getHandle())
        const authBefore = incarnationFromIdentity(getLastAuthenticatedIdentity?.() ?? null)
        let incumbentReplaced = false
        const onIncumbentReplaced = (incumbent: DaemonPidOwner | null): void => {
          incumbentReplaced = true
          if (incumbent) {
            retireProvenIncarnation(tracker, incumbent)
          } else {
            retireAttributedIncumbents(tracker, [handleBefore, authBefore])
          }
        }
        try {
          // Preserve the live handle if throttled so a subsequent death is still observed.
          await spawner.ensureRunning(undefined, undefined, undefined, {
            clearHandleOnAdmit: true,
            replaceReason: reason,
            onIncumbentReplaced
          })
        } catch (error) {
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
        tracker.completedRecoverySeq++
        dropReadoptedSurvivor(tracker, nextHandle, nextInc)
        markPendingEligibleForFlush(tracker)
        flushOrDeferEligibleDeaths(tracker)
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

      const currentHandleInc = incarnationFromHandle(spawner.getHandle())
      // Coalesce duplicate death reports for the same incarnation if an earlier queued call already recovered it.
      if (
        tracker.completedRecoverySeq !== entryRecoverySeq &&
        currentHandleInc &&
        (!observedAtCall ||
          !sameObservedIncarnation(currentHandleInc, observedAtCall) ||
          currentHandleInc.adopted)
      ) {
        return undefined
      }

      const authInc = incarnationFromIdentity(getLastAuthenticatedIdentity?.() ?? null)
      recordPendingDeath(tracker, selectActiveIncarnation(currentHandleInc, authInc, tracker))
      spawner.resetHandle()

      try {
        await spawner.ensureRunning(undefined, undefined, undefined, {
          onIncumbentReplaced: (incumbent) => {
            if (incumbent) {
              retireProvenIncarnation(tracker, incumbent)
            }
          }
        })
      } catch (error) {
        if (
          !(error instanceof DaemonCrashLoopError) &&
          !launchSignal.aborted &&
          !isAbortError(error)
        ) {
          markPendingEligibleForFlush(tracker)
          flushOrDeferEligibleDeaths(tracker)
        }
        throw error
      }

      const nextHandle = spawner.getHandle()
      const release = takeDaemonAdoptionLeaseRelease(nextHandle)
      const nextInc = incarnationFromHandle(nextHandle)
      tracker.completedRecoverySeq++
      dropReadoptedSurvivor(tracker, nextHandle, nextInc)
      markPendingEligibleForFlush(tracker)
      flushOrDeferEligibleDeaths(tracker)
      reviveObservedIncarnation(tracker, nextInc)
      return release
    })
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
    () => adapter?.getLastAuthenticatedDaemonIdentity() ?? null,
    () => adapter?.isPermanentlyClosed() === true
  )
  adapter = new DaemonPtyAdapter({
    ...info,
    pidPath: getDaemonPidPath(runtimeDir),
    profileScope: runtimeDir,
    runtimeDir,
    packagedAppVersion: spawner.staleDaemonRecycleVersion,
    historyPath,
    respawn,
    onAuthenticatedIdentity: (identity) => noteDaemonIncarnationObservedLive(spawner, identity)
  })
  return adapter
}
