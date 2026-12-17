import {
  getHostDaemonLaunchSignal,
  isHostStoppingOrShuttingDown,
  pendingHostQuitVeto,
  pendingHostUninstallValidation
} from '../../../startup/quit/host-shutdown-state'
import {
  DaemonEndpointOwnershipError,
  takeDaemonAdoptionLeaseRelease
} from '../../launch/daemon-endpoint-adoption'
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
  incarnationFromOwner,
  isLaunchCancellationError,
  runSerializedQueue,
  sameObservedIncarnation,
  selectGuardOwner,
  type ObservedIncarnation
} from './daemon-incarnation-match'
import {
  clearUnackedPendingRestartStop,
  emitPendingReplacements,
  markPendingEligibleForFlush,
  promoteConfirmedUncertainPredecessors,
  promoteEligibleAbnormalPending,
  queueUnretiredAbnormalTarget,
  recheckAbnormalIncarnations,
  reconcilePendingRestartStops
} from './daemon-recovery-reconciliation'
export * from './daemon-recovery-reconciliation'
import { runIntentionalDaemonReplacement } from './daemon-replacement-settlement'
import {
  isDaemonRestartInFlight,
  LocalPtyProviderChangedError,
  settledDaemonRestart
} from './daemon-restart-state'

function hasEligiblePendingTelemetry(tracker: DaemonDeathTracker): boolean {
  return (
    tracker.pending.some(
      (item) => item.eligibleForFlush === true || item.eligibleOnAbnormalExit === true
    ) ||
    tracker.pendingReplacements.length > 0 ||
    tracker.uncertainPredecessors.some((item) => item.eligibleForFlush === true)
  )
}

function emitEligibleTelemetry(tracker: DaemonDeathTracker): void {
  reconcilePendingRestartStops(tracker)
  promoteConfirmedUncertainPredecessors(tracker)
  promoteEligibleAbnormalPending(tracker)
  emitPendingDeaths(tracker, { eligibleOnly: true })
  emitPendingReplacements(tracker)
}

function isTelemetryDeferred(ignoreRestartFence = false): boolean {
  return isHostStoppingOrShuttingDown() || (!ignoreRestartFence && isDaemonRestartInFlight())
}

function scheduleVetoFlush(tracker: DaemonDeathTracker, ignoreRestartFence = false): void {
  const reversibleFence =
    (ignoreRestartFence ? undefined : settledDaemonRestart()) ??
    pendingHostQuitVeto() ??
    pendingHostUninstallValidation()
  if (!reversibleFence || tracker.vetoFlushScheduled || !hasEligiblePendingTelemetry(tracker)) {
    return
  }
  tracker.vetoFlushScheduled = true
  void reversibleFence.finally(() => {
    const flush = (): void => {
      tracker.vetoFlushScheduled = false
      if (!isTelemetryDeferred()) {
        emitEligibleTelemetry(tracker)
      } else {
        // Another reversible fence (e.g. restart/quit/validation) may still be open.
        scheduleVetoFlush(tracker)
      }
    }
    if (tracker.recoveryInFlight) {
      // Never consume exit records or flush mid-recovery while stale-kill/preflight is inspecting them.
      void runSerializedQueue(tracker, async () => {
        flush()
      })
    } else {
      flush()
    }
  })
}

function flushOrDeferEligibleTelemetry(
  tracker: DaemonDeathTracker,
  options?: { ignoreRestartFence?: boolean }
): void {
  const ignore = options?.ignoreRestartFence === true
  if (!isTelemetryDeferred(ignore)) {
    emitEligibleTelemetry(tracker)
  } else {
    scheduleVetoFlush(tracker, ignore)
  }
}

/** Mark an incarnation retired once a user-initiated restart proves it stopped the daemon. */
export const noteDaemonIncarnationRetiredByRestart = (
  spawner: DaemonSpawner,
  identity: DaemonPidOwner,
  options?: { matchOnly?: boolean }
): void => retireProvenIncarnation(getDeathTracker(spawner), identity, options)

/** Revive a daemon observed live on direct authenticated reconnect so future exits are never suppressed. */
export const noteDaemonIncarnationObservedLive = (
  spawner: DaemonSpawner,
  identity: DaemonEndpointIdentity
): void => observeDirectAuthenticatedLive(getDeathTracker(spawner), identity)

/** Flush any pre-existing already-dead throttled or crashed target incarnation once manual restart commits recovery. */
export function reconcilePendingDeathsOnRestartCommit(
  spawner: DaemonSpawner,
  replacedTarget?: DaemonEndpointIdentity | null
): void {
  const tracker = getDeathTracker(spawner)
  reconcilePendingRestartStops(tracker)
  promoteConfirmedUncertainPredecessors(tracker)
  const nextInc = incarnationFromHandle(spawner.getHandle())
  queueUnretiredAbnormalTarget(tracker, replacedTarget, {
    exclude: nextInc,
    eligibleForFlush: true
  })
  if (nextInc) {
    // A late timeout from the outgoing adapter must never emit or retire the newly committed successor.
    tracker.pending = tracker.pending.filter((item) => !sameObservedIncarnation(item, nextInc))
    tracker.uncertainPredecessors = tracker.uncertainPredecessors.filter(
      (item) => !sameObservedIncarnation(item, nextInc)
    )
  }
  promoteConfirmedUncertainPredecessors(tracker, { eligibleForFlush: true })
  markPendingEligibleForFlush(tracker)
  flushOrDeferEligibleTelemetry(tracker, { ignoreRestartFence: true })
  clearUnackedPendingRestartStop(spawner, replacedTarget)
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
      tracker.recoveryInFlight = true
      try {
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
          flushOrDeferEligibleTelemetry(tracker)
          throw new LocalPtyProviderChangedError()
        }
        const launchSignal = getHostDaemonLaunchSignal()

        if (reason !== 'daemon_died') {
          return await runIntentionalDaemonReplacement({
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
        reconcilePendingRestartStops(tracker)
        promoteConfirmedUncertainPredecessors(tracker)
        const pendingBefore = [...tracker.pending]
        const activeBefore = selectActiveIncarnation(currentHandleInc, authInc, tracker)
        const knownOwner = selectGuardOwner(currentHandleInc, authInc, tracker)
        recordPendingDeath(tracker, activeBefore)
        spawner.resetHandle()

        const provenReplacedThisCall: ObservedIncarnation[] = []
        const observedDuringCall: ObservedIncarnation[] = []
        tracker.observedDuringRecovery = observedDuringCall

        try {
          await spawner.ensureRunning(undefined, undefined, undefined, {
            onIncumbentReplaced: (incumbent, details) => {
              if (incumbent && !details?.confirmedAbsentOnly) {
                provenReplacedThisCall.push(incarnationFromOwner(incumbent))
                retireProvenIncarnation(tracker, incumbent, { matchOnly: true })
              }
            },
            knownOwner
          })
        } catch (error) {
          if (tracker.observedDuringRecovery === observedDuringCall) {
            tracker.observedDuringRecovery = null
          }
          promoteConfirmedUncertainPredecessors(tracker)
          const isNormalFailure =
            !(error instanceof DaemonCrashLoopError) &&
            !isLaunchCancellationError(error, launchSignal) &&
            spawner.getShutdownGeneration() === entryShutdownGen
          recheckAbnormalIncarnations(
            tracker,
            [activeBefore, ...pendingBefore, ...observedDuringCall, tracker.lastObservedLive],
            provenReplacedThisCall,
            null,
            { eligibleForFlush: isNormalFailure, retainSuperseded: true }
          )
          // Ownership refusal means an incumbent could not be confirmed stopped; only proven abnormal exits may flush.
          if (isNormalFailure && !(error instanceof DaemonEndpointOwnershipError)) {
            markPendingEligibleForFlush(tracker)
          }
          if (spawner.getShutdownGeneration() === entryShutdownGen) {
            flushOrDeferEligibleTelemetry(tracker)
          }
          throw error
        }
        if (tracker.observedDuringRecovery === observedDuringCall) {
          tracker.observedDuringRecovery = null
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
        recheckAbnormalIncarnations(
          tracker,
          [activeBefore, ...pendingBefore, ...observedDuringCall, tracker.lastObservedLive],
          provenReplacedThisCall,
          nextInc,
          { eligibleForFlush: true }
        )
        markPendingEligibleForFlush(tracker)
        flushOrDeferEligibleTelemetry(tracker)
        reviveObservedIncarnation(tracker, nextInc)
        return release
      } finally {
        tracker.recoveryInFlight = false
      }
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
    () => adapter?.getLatestObservedDaemonIdentity() ?? null,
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
