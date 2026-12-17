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
import type { DaemonEndpointIdentity } from '../../protocol/daemon-hello-protocol'
import { DaemonPtyAdapter } from '../adapter/daemon-pty-adapter'
import type { DaemonRespawnReason } from '../adapter/daemon-pty-adapter-options'
import {
  dropReadoptedSurvivor,
  emitPendingDeaths,
  getDeathTracker,
  markPendingEligibleForFlush,
  observeDirectAuthenticatedLive,
  recordPendingDeath,
  retireProvenIncarnation,
  reviveObservedIncarnation,
  selectActiveIncarnation,
  type DaemonDeathTracker
} from './daemon-death-tracker'
import {
  incarnationFromHandle,
  incarnationFromIdentity,
  runSerializedQueue,
  sameObservedIncarnation
} from './daemon-incarnation-match'
import {
  emitPendingReplacements,
  isLaunchCancellationError,
  promoteConfirmedUncertainPredecessors,
  runIntentionalDaemonReplacement
} from './daemon-replacement-settlement'
import { isDaemonRestartInFlight, LocalPtyProviderChangedError } from './daemon-restart-state'

function hasEligiblePendingTelemetry(tracker: DaemonDeathTracker): boolean {
  return (
    tracker.pending.some((item) => item.eligibleForFlush === true) ||
    tracker.pendingReplacements.length > 0
  )
}

function emitEligibleTelemetry(tracker: DaemonDeathTracker): void {
  emitPendingDeaths(tracker, { eligibleOnly: true })
  emitPendingReplacements(tracker)
}

function scheduleVetoFlush(tracker: DaemonDeathTracker): void {
  const reversibleFence = pendingHostQuitVeto() ?? pendingHostUninstallValidation()
  if (!reversibleFence || tracker.vetoFlushScheduled || !hasEligiblePendingTelemetry(tracker)) {
    return
  }
  tracker.vetoFlushScheduled = true
  void reversibleFence.finally(() => {
    tracker.vetoFlushScheduled = false
    if (!isHostStoppingOrShuttingDown()) {
      emitEligibleTelemetry(tracker)
    } else {
      // Another reversible fence (e.g. quit pending behind uninstall validation) may still be open.
      scheduleVetoFlush(tracker)
    }
  })
}

function flushOrDeferEligibleTelemetry(tracker: DaemonDeathTracker): void {
  if (!isHostStoppingOrShuttingDown()) {
    emitEligibleTelemetry(tracker)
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
  promoteConfirmedUncertainPredecessors(tracker)
  const nextInc = incarnationFromHandle(spawner.getHandle())
  if (nextInc) {
    // A late timeout from the outgoing adapter must never emit or retire the newly committed successor.
    tracker.pending = tracker.pending.filter((item) => !sameObservedIncarnation(item, nextInc))
    tracker.uncertainPredecessors = []
  }
  markPendingEligibleForFlush(tracker)
  flushOrDeferEligibleTelemetry(tracker)
  reviveObservedIncarnation(tracker, nextInc)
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

    return runSerializedQueue(tracker, async () => {
      if (spawner.getShutdownGeneration() !== entryShutdownGen || isAdapterClosed?.() === true) {
        throw new Error('Daemon respawn canceled during shutdown')
      }
      if (isDaemonRestartInFlight()) {
        // Carry a still-unretired observed death into restart reconciliation unless an earlier call already recovered it.
        if (
          reason === 'daemon_died' &&
          tracker.completedRecoverySeq === entryRecoverySeq &&
          observedAtCall &&
          (!observedAtCall.key || !tracker.retiredKeys.has(observedAtCall.key))
        ) {
          recordPendingDeath(tracker, observedAtCall)
        }
        throw new LocalPtyProviderChangedError()
      }
      const launchSignal = getHostDaemonLaunchSignal()

      if (reason !== 'daemon_died') {
        return runIntentionalDaemonReplacement({
          spawner,
          tracker,
          reason,
          entryShutdownGen,
          launchSignal,
          getLastAuthenticatedIdentity,
          flushOrDeferEligibleTelemetry
        })
      }

      const currentHandleInc = incarnationFromHandle(spawner.getHandle())
      // Coalesce duplicate death reports if an earlier queued recovery already succeeded and installed a live handle.
      if (tracker.completedRecoverySeq !== entryRecoverySeq && currentHandleInc) {
        return undefined
      }

      const authInc = incarnationFromIdentity(getLastAuthenticatedIdentity?.() ?? null)
      promoteConfirmedUncertainPredecessors(tracker)
      recordPendingDeath(tracker, selectActiveIncarnation(currentHandleInc, authInc, tracker))
      spawner.resetHandle()

      try {
        await spawner.ensureRunning(undefined, undefined, undefined, {
          onIncumbentReplaced: (incumbent) => {
            if (incumbent) {
              retireProvenIncarnation(tracker, incumbent, { matchOnly: true })
            }
          }
        })
      } catch (error) {
        promoteConfirmedUncertainPredecessors(tracker)
        if (
          !(error instanceof DaemonCrashLoopError) &&
          !isLaunchCancellationError(error, launchSignal) &&
          spawner.getShutdownGeneration() === entryShutdownGen
        ) {
          markPendingEligibleForFlush(tracker)
          flushOrDeferEligibleTelemetry(tracker)
        }
        throw error
      }

      const nextHandle = spawner.getHandle()
      const release = takeDaemonAdoptionLeaseRelease(nextHandle)
      if (spawner.getShutdownGeneration() !== entryShutdownGen) {
        release?.()
        throw new Error('Daemon respawn canceled during shutdown')
      }
      const nextInc = incarnationFromHandle(nextHandle)
      tracker.completedRecoverySeq++
      dropReadoptedSurvivor(tracker, nextHandle, nextInc)
      promoteConfirmedUncertainPredecessors(tracker)
      if (nextInc) {
        tracker.uncertainPredecessors = []
      }
      markPendingEligibleForFlush(tracker)
      flushOrDeferEligibleTelemetry(tracker)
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
    onAuthenticatedIdentity: (identity) => noteDaemonIncarnationObservedLive(spawner, identity),
    onIdleRetirementAccepted: (identity) => noteDaemonIncarnationRetiredByRestart(spawner, identity)
  })
  return adapter
}
