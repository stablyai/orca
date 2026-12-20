import { agyProfileRoutingEnabled } from '../../../../shared/shell/launch/agents/agy-shell-function'
import * as hostShutdown from '../../../startup/quit/host-shutdown-state'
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
import type { DaemonEndpointIdentity } from '../../protocol/daemon-hello-protocol'
import { DaemonPtyAdapter } from '../adapter/daemon-pty-adapter'
import type { DaemonRespawnReason } from '../adapter/daemon-pty-adapter-options'
import * as death from './daemon-death-tracker'
import * as match from './daemon-incarnation-match'
import * as order from './daemon-incarnation-order'
import * as reconcile from './daemon-recovery-reconciliation'
export * from './daemon-recovery-reconciliation'
import { runIntentionalDaemonReplacement } from './daemon-replacement-settlement'
import {
  isDaemonRestartInFlight,
  LocalPtyProviderChangedError,
  settledDaemonRestart
} from './daemon-restart-state'

function hasEligiblePendingTelemetry(tracker: death.DaemonDeathTracker): boolean {
  return (
    tracker.pending.some(
      (item) => item.eligibleForFlush === true || item.eligibleOnAbnormalExit === true
    ) ||
    tracker.pendingReplacements.length > 0 ||
    tracker.uncertainPredecessors.some((item) => item.eligibleForFlush === true)
  )
}

function emitEligibleTelemetry(tracker: death.DaemonDeathTracker): void {
  reconcile.reconcilePendingRestartStops(tracker)
  reconcile.promoteConfirmedUncertainPredecessors(tracker)
  reconcile.promoteEligibleAbnormalPending(tracker)
  death.emitPendingDeaths(tracker, { eligibleOnly: true })
  reconcile.emitPendingReplacements(tracker)
}

function isTelemetryDeferred(ignoreRestartFence = false): boolean {
  return (
    hostShutdown.isHostStoppingOrShuttingDown() ||
    (!ignoreRestartFence && isDaemonRestartInFlight())
  )
}

function scheduleVetoFlush(tracker: death.DaemonDeathTracker, ignoreRestartFence = false): void {
  const reversibleFence =
    (ignoreRestartFence ? undefined : settledDaemonRestart()) ??
    hostShutdown.pendingHostQuitVeto() ??
    hostShutdown.pendingHostUninstallValidation()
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
      void match.runSerializedQueue(tracker, async () => {
        flush()
      })
    } else {
      flush()
    }
  })
}

function flushOrDeferEligibleTelemetry(
  tracker: death.DaemonDeathTracker,
  options?: { ignoreRestartFence?: boolean }
): void {
  const ignore = options?.ignoreRestartFence === true
  if (!isTelemetryDeferred(ignore)) {
    emitEligibleTelemetry(tracker)
  } else {
    scheduleVetoFlush(tracker, ignore)
  }
}

/** Flush any pre-existing already-dead throttled or crashed target incarnation once manual restart commits recovery. */
export function reconcilePendingDeathsOnRestartCommit(
  spawner: DaemonSpawner,
  replacedTarget?: DaemonEndpointIdentity | null
): void {
  const tracker = death.getDeathTracker(spawner)
  reconcile.reconcilePendingRestartStops(tracker)
  reconcile.promoteConfirmedUncertainPredecessors(tracker)
  const nextInc = match.incarnationFromHandle(spawner.getHandle())
  reconcile.queueUnretiredAbnormalTarget(tracker, replacedTarget, {
    exclude: nextInc,
    eligibleForFlush: true
  })
  if (nextInc) {
    // A late timeout from the outgoing adapter must never emit or retire the newly committed successor.
    tracker.pending = tracker.pending.filter(
      (item) => !match.sameObservedIncarnation(item, nextInc)
    )
    tracker.uncertainPredecessors = tracker.uncertainPredecessors.filter(
      (item) => !match.sameObservedIncarnation(item, nextInc)
    )
  }
  reconcile.promoteConfirmedUncertainPredecessors(tracker, { eligibleForFlush: true })
  reconcile.markPendingEligibleForFlush(tracker)
  flushOrDeferEligibleTelemetry(tracker, { ignoreRestartFence: true })
  reconcile.clearUnackedPendingRestartStop(spawner, replacedTarget)
  death.reviveObservedIncarnation(tracker, nextInc)
}

export function createCurrentDaemonRespawnHandler(
  spawner: DaemonSpawner,
  getLastAuthenticatedIdentity?: () => DaemonEndpointIdentity | null,
  isAdapterClosed?: () => boolean
): (reason: DaemonRespawnReason) => Promise<(() => void) | undefined> {
  const tracker = death.getDeathTracker(spawner)

  return (reason) => {
    const entryShutdownGen = spawner.getShutdownGeneration()
    const entryRecoverySeq = tracker.completedRecoverySeq
    const observedAtCall =
      reason === 'daemon_died'
        ? death.selectActiveIncarnation(
            match.incarnationFromHandle(spawner.getHandle()),
            match.incarnationFromIdentity(getLastAuthenticatedIdentity?.() ?? null),
            tracker
          )
        : null

    return match.runSerializedQueue(tracker, async () => {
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
            death.recordPendingDeath(tracker, observedAtCall)
          }
          flushOrDeferEligibleTelemetry(tracker)
          throw new LocalPtyProviderChangedError()
        }
        const launchSignal = hostShutdown.getHostDaemonLaunchSignal()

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

        const currentHandleInc = match.incarnationFromHandle(spawner.getHandle())
        // Coalesce duplicate death reports if an earlier queued recovery already succeeded and installed a live handle.
        if (tracker.completedRecoverySeq !== entryRecoverySeq && currentHandleInc) {
          return undefined
        }

        const authInc = match.incarnationFromIdentity(getLastAuthenticatedIdentity?.() ?? null)
        reconcile.reconcilePendingRestartStops(tracker)
        reconcile.promoteConfirmedUncertainPredecessors(tracker)
        const pendingBefore = [...tracker.pending]
        const activeBefore = death.selectActiveIncarnation(currentHandleInc, authInc, tracker)
        const knownOwner = order.selectGuardOwner(currentHandleInc, authInc, tracker)
        death.recordPendingDeath(tracker, activeBefore)
        spawner.resetHandle()

        const provenReplacedThisCall: match.ObservedIncarnation[] = []
        const observedDuringCall: match.ObservedIncarnation[] = []
        tracker.observedDuringRecovery = observedDuringCall

        try {
          await spawner.ensureRunning(undefined, undefined, undefined, {
            onIncumbentReplaced: (incumbent, details) => {
              if (!incumbent) {
                return
              }
              if (details?.unprovenLiveOwner) {
                order.noteUnprovenLiveOwner(tracker, incumbent)
                return
              }
              if (details?.confirmedAbsentOnly) {
                order.markIncarnationProvenStopped(tracker, incumbent)
                return
              }
              provenReplacedThisCall.push(match.incarnationFromOwner(incumbent))
              death.retireProvenIncarnation(tracker, incumbent, {
                matchOnly: true,
                provenStopped: details?.provenStopped
              })
            },
            knownOwner,
            getKnownOwner: () =>
              reconcile.getKnownGuardOwner(spawner, getLastAuthenticatedIdentity?.() ?? null)
          })
        } catch (error) {
          if (tracker.observedDuringRecovery === observedDuringCall) {
            tracker.observedDuringRecovery = null
          }
          reconcile.promoteConfirmedUncertainPredecessors(tracker)
          const isNormalFailure =
            !(error instanceof DaemonCrashLoopError) &&
            !match.isLaunchCancellationError(error, launchSignal) &&
            spawner.getShutdownGeneration() === entryShutdownGen
          reconcile.recheckAbnormalIncarnations(
            tracker,
            [activeBefore, ...pendingBefore, ...observedDuringCall, tracker.lastObservedLive],
            provenReplacedThisCall,
            null,
            { eligibleForFlush: isNormalFailure, retainSuperseded: true }
          )
          // Ownership refusal means an incumbent could not be confirmed stopped; only proven abnormal exits may flush.
          if (isNormalFailure && !(error instanceof DaemonEndpointOwnershipError)) {
            reconcile.markPendingEligibleForFlush(tracker)
          } else if (isNormalFailure) {
            order.noteRespawnOutcome(tracker, true)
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
        const nextInc = match.incarnationFromHandle(nextHandle)
        tracker.completedRecoverySeq++
        order.noteRespawnOutcome(tracker, false)
        death.dropReadoptedSurvivor(tracker, nextHandle, nextInc)
        reconcile.promoteConfirmedUncertainPredecessors(tracker)
        reconcile.recheckAbnormalIncarnations(
          tracker,
          [activeBefore, ...pendingBefore, ...observedDuringCall, tracker.lastObservedLive],
          provenReplacedThisCall,
          nextInc,
          { eligibleForFlush: true }
        )
        reconcile.markPendingEligibleForFlush(tracker)
        flushOrDeferEligibleTelemetry(tracker)
        death.reviveObservedIncarnation(tracker, nextInc)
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
    onAuthenticatedIdentity: (identity) => {
      reconcile.noteDaemonIncarnationObservedLive(spawner, identity)
      if (agyProfileRoutingEnabled()) {
        void import('../../../antigravity/native-account-host')
          .then((host) => host.repairAgyHostPointer())
          .catch((error: unknown) =>
            console.warn('[antigravity] Could not load account service', error)
          )
      }
    },
    onIdleRetirementAccepted: (identity) =>
      reconcile.noteDaemonIncarnationRetiredByRestart(spawner, identity, { provenStopped: false })
  })
  return adapter
}
