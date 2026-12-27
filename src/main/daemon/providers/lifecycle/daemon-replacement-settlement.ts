import type { DaemonReplaceReason } from '../../../../shared/telemetry/daemon-lifecycle-telemetry'
import type { DaemonPidOwner } from '../../endpoint/identity/daemon-endpoint-incarnation'
import {
  DaemonEndpointOwnershipError,
  takeDaemonAdoptionLeaseRelease
} from '../../launch/daemon-endpoint-adoption'
import {
  getDaemonExitClassification,
  takeLastDaemonExit,
  type DaemonExitClassification
} from '../../launch/daemon-exit-record'
import { DaemonCrashLoopError } from '../../launch/daemon-respawn-throttle'
import type { DaemonSpawner } from '../../launch/daemon-spawner'
import type { DaemonEndpointIdentity } from '../../protocol/daemon-hello-protocol'
import {
  dropReadoptedSurvivor,
  markKeyRetired,
  recordPendingDeath,
  retireAttributedIncumbents,
  retireProvenIncarnation,
  reviveObservedIncarnation,
  selectActiveIncarnation,
  type DaemonDeathTracker
} from './daemon-death-tracker'
import {
  exitMatchForIncarnation,
  incarnationFromHandle,
  incarnationFromIdentity,
  incarnationFromOwner,
  isLaunchCancellationError,
  sameObservedIncarnation,
  type ObservedIncarnation
} from './daemon-incarnation-match'
import {
  isStrictlyOlderIncarnation,
  markIncarnationProvenStopped,
  noteRespawnOutcome,
  noteUnprovenLiveOwner,
  pickNewerCandidate,
  recordUncertainPredecessor,
  selectGuardOwner
} from './daemon-incarnation-order'
import {
  markPendingEligibleForFlush,
  promoteConfirmedUncertainPredecessors,
  recheckAbnormalIncarnations,
  reconcilePendingRestartStops,
  recordPendingReplacement
} from './daemon-recovery-reconciliation'

export async function runIntentionalDaemonReplacement(params: {
  spawner: DaemonSpawner
  tracker: DaemonDeathTracker
  reason: DaemonReplaceReason
  entryShutdownGen: number
  launchSignal: AbortSignal
  getLastAuthenticatedIdentity?: () => DaemonEndpointIdentity | null
  flushOrDeferEligibleTelemetry: (tracker: DaemonDeathTracker) => void
}): Promise<(() => void) | undefined> {
  const {
    spawner,
    tracker,
    reason,
    entryShutdownGen,
    launchSignal,
    getLastAuthenticatedIdentity,
    flushOrDeferEligibleTelemetry
  } = params
  reconcilePendingRestartStops(tracker)
  promoteConfirmedUncertainPredecessors(tracker)
  const pendingBefore = [...tracker.pending]
  const handleBefore = incarnationFromHandle(spawner.getHandle())
  const observedBefore = tracker.lastObservedLive
  const authBefore = incarnationFromIdentity(getLastAuthenticatedIdentity?.() ?? null)
  const activeBefore = selectActiveIncarnation(handleBefore, authBefore, tracker)
  const priorCandidates = [activeBefore, handleBefore, observedBefore, authBefore]

  const activeMatch = activeBefore ? exitMatchForIncarnation(activeBefore) : null
  const activeExitKind = (): DaemonExitClassification =>
    activeMatch ? getDaemonExitClassification(activeMatch) : 'unknown'
  const isActiveUnretired = (): boolean =>
    activeBefore !== null && (!activeBefore.key || !tracker.retiredKeys.has(activeBefore.key))
  const isActiveConfirmedCrashed = (): boolean =>
    isActiveUnretired() &&
    (tracker.pending.some((item) => sameObservedIncarnation(item, activeBefore!)) ||
      activeExitKind() === 'abnormal')
  const consumeActiveExit = (): void => {
    if (activeMatch && takeLastDaemonExit(undefined, activeMatch) !== null && activeBefore) {
      markIncarnationProvenStopped(tracker, activeBefore)
    }
  }
  const commitInferredSelfRetirement = (allowTelemetry: boolean): void => {
    const hadUnretiredActive = isActiveUnretired()
    const exitKind = activeExitKind()
    if (exitKind === 'clean') {
      consumeActiveExit()
    }
    retireAttributedIncumbents(tracker, priorCandidates)
    if (allowTelemetry && hadUnretiredActive) {
      recordPendingReplacement(tracker, reason, 0, activeBefore)
      flushOrDeferEligibleTelemetry(tracker)
    } else if (!allowTelemetry && hadUnretiredActive && activeBefore && exitKind === 'unknown') {
      recordUncertainPredecessor(tracker, activeBefore, { eligibleForFlush: false })
    }
  }

  let activeBeforeProvenReplaced = false
  let provenOtherReplaced = false
  let inferredSelfRetirement = false
  const provenReplacedThisCall: ObservedIncarnation[] = []
  const observedDuringCall: ObservedIncarnation[] = []
  const onIncumbentReplaced = (
    incumbent: DaemonPidOwner | null,
    details?: {
      confirmedAbsentOnly?: boolean
      provenStopped?: boolean
      unprovenLiveOwner?: boolean
    }
  ): void => {
    if (details?.unprovenLiveOwner) {
      if (incumbent) {
        noteUnprovenLiveOwner(tracker, incumbent)
      }
      return
    }
    if (details?.confirmedAbsentOnly) {
      if (incumbent) {
        markIncarnationProvenStopped(tracker, incumbent)
      }
      return
    }
    if (incumbent) {
      const incumbentInc = incarnationFromOwner(incumbent)
      provenReplacedThisCall.push(incumbentInc)
      if (activeBefore && sameObservedIncarnation(activeBefore, incumbentInc)) {
        activeBeforeProvenReplaced = true
        retireProvenIncarnation(tracker, incumbent, {
          supersededCandidates: priorCandidates,
          provenStopped: details?.provenStopped
        })
      } else {
        provenOtherReplaced = true
        retireProvenIncarnation(tracker, incumbent, {
          matchOnly: true,
          provenStopped: details?.provenStopped
        })
      }
      return
    }
    inferredSelfRetirement = true
  }

  const clearObserved = () => {
    if (tracker.observedDuringRecovery === observedDuringCall) {
      tracker.observedDuringRecovery = null
    }
  }
  tracker.observedDuringRecovery = observedDuringCall
  const getKnownOwner = () =>
    selectGuardOwner(
      incarnationFromHandle(spawner.getHandle()),
      incarnationFromIdentity(getLastAuthenticatedIdentity?.() ?? null),
      tracker
    )
  const knownOwner = selectGuardOwner(handleBefore, authBefore, tracker)
  try {
    // Preserve the live handle if throttled so a subsequent death is still observed.
    await spawner.ensureRunning(undefined, undefined, undefined, {
      clearHandleOnAdmit: true,
      replaceReason: reason,
      onIncumbentReplaced,
      knownOwner,
      getKnownOwner
    })
  } catch (error) {
    clearObserved()
    reconcilePendingRestartStops(tracker)
    promoteConfirmedUncertainPredecessors(tracker)
    const isNormalFailure =
      !(error instanceof DaemonCrashLoopError) &&
      !isLaunchCancellationError(error, launchSignal) &&
      spawner.getShutdownGeneration() === entryShutdownGen
    const observedNewerThanActive =
      activeBefore !== null &&
      observedDuringCall.some(
        (obs) =>
          !sameObservedIncarnation(obs, activeBefore) &&
          (isStrictlyOlderIncarnation(activeBefore, obs, tracker.observedOrderByKey) ||
            obs.startedAtMs === null ||
            activeBefore.startedAtMs === null ||
            obs.startedAtMs >= activeBefore.startedAtMs)
      )
    // Dispose of activeBefore BEFORE rechecking other observed candidates so every incarnation has one disposition.
    if (!activeBeforeProvenReplaced && isActiveConfirmedCrashed()) {
      recordPendingDeath(tracker, activeBefore)
    } else if (!activeBeforeProvenReplaced && inferredSelfRetirement) {
      commitInferredSelfRetirement(isNormalFailure)
    } else if (!activeBeforeProvenReplaced && isActiveUnretired() && activeExitKind() === 'clean') {
      consumeActiveExit()
      retireAttributedIncumbents(tracker, priorCandidates)
    } else if (!activeBeforeProvenReplaced && provenOtherReplaced) {
      const wasUnretired = isActiveUnretired()
      retireAttributedIncumbents(tracker, priorCandidates)
      if (wasUnretired && activeBefore) {
        recordUncertainPredecessor(tracker, activeBefore, { eligibleForFlush: isNormalFailure })
      }
    } else if (
      !activeBeforeProvenReplaced &&
      !observedNewerThanActive &&
      activeBefore &&
      !tracker.retiredKeys.has(activeBefore.key ?? '')
    ) {
      const currentLive =
        tracker.lastObservedLive && !tracker.retiredKeys.has(tracker.lastObservedLive.key ?? '')
          ? tracker.lastObservedLive
          : null
      tracker.lastObservedLive = currentLive
        ? pickNewerCandidate(activeBefore, currentLive, tracker.observedOrderByKey)
        : activeBefore
    } else if (!activeBeforeProvenReplaced && observedNewerThanActive && activeBefore) {
      const wasUnretired = isActiveUnretired()
      const exitKind = activeExitKind()
      if (exitKind === 'clean') {
        consumeActiveExit()
      }
      retireAttributedIncumbents(tracker, priorCandidates)
      if (wasUnretired && exitKind === 'unknown') {
        recordUncertainPredecessor(tracker, activeBefore, { eligibleForFlush: isNormalFailure })
      }
    }
    recheckAbnormalIncarnations(
      tracker,
      [...pendingBefore, ...observedDuringCall],
      provenReplacedThisCall,
      null,
      { eligibleForFlush: isNormalFailure, retainSuperseded: true }
    )
    if (isNormalFailure) {
      markPendingEligibleForFlush(tracker)
      noteRespawnOutcome(tracker, error instanceof DaemonEndpointOwnershipError)
    }
    if (spawner.getShutdownGeneration() === entryShutdownGen) {
      flushOrDeferEligibleTelemetry(tracker)
    }
    throw error
  }
  clearObserved()

  const nextHandle = spawner.getHandle()
  const release = takeDaemonAdoptionLeaseRelease(nextHandle)
  if (spawner.getShutdownGeneration() !== entryShutdownGen) {
    release?.()
    throw new Error('Daemon respawn canceled during shutdown')
  }
  const nextInc = incarnationFromHandle(nextHandle)
  tracker.completedRecoverySeq++
  noteRespawnOutcome(tracker, false)
  dropReadoptedSurvivor(tracker, nextHandle, nextInc)
  reconcilePendingRestartStops(tracker)
  promoteConfirmedUncertainPredecessors(tracker)
  const sameAsActive =
    activeBefore !== null && nextInc !== null && sameObservedIncarnation(activeBefore, nextInc)
  // Dispose of activeBefore BEFORE rechecking other observed candidates so every incarnation gets one disposition.
  if (!sameAsActive && !activeBeforeProvenReplaced && isActiveUnretired()) {
    if (isActiveConfirmedCrashed()) {
      recordPendingDeath(tracker, activeBefore)
    } else if (inferredSelfRetirement) {
      commitInferredSelfRetirement(true)
    } else if (activeExitKind() === 'clean') {
      consumeActiveExit()
      retireAttributedIncumbents(tracker, priorCandidates)
    } else if (nextInc && !provenOtherReplaced && nextHandle?.adopted !== true) {
      recordPendingDeath(tracker, activeBefore)
    } else if (nextInc && activeBefore) {
      recordUncertainPredecessor(tracker, activeBefore, { eligibleForFlush: true })
    }
  }
  recheckAbnormalIncarnations(
    tracker,
    [...pendingBefore, ...observedDuringCall, tracker.lastObservedLive],
    provenReplacedThisCall,
    nextInc,
    { eligibleForFlush: true }
  )
  markPendingEligibleForFlush(tracker)
  flushOrDeferEligibleTelemetry(tracker)
  if (nextInc) {
    for (const prior of priorCandidates) {
      if (prior?.key && !sameObservedIncarnation(prior, nextInc)) {
        markKeyRetired(tracker, prior.key)
      }
    }
    reviveObservedIncarnation(tracker, nextInc)
  }
  return release
}
