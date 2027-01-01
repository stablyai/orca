import type { DaemonReplaceReason } from '#shared/telemetry/daemon-lifecycle-telemetry'
import {
  DaemonEndpointOwnershipError,
  takeDaemonAdoptionLeaseRelease
} from '../../launch/daemon-endpoint-adoption'
import { DaemonCrashLoopError } from '../../launch/daemon-respawn-throttle'
import type { DaemonProcessHandle, DaemonSpawner } from '../../launch/daemon-spawner'
import type { OnIncumbentReplacedCallback } from '../../launch/daemon-spawner-types'
import type { DaemonEndpointIdentity } from '../../protocol/daemon-hello-protocol'
import { ActiveIncumbent } from './daemon-active-incumbent'
import {
  dropReadoptedSurvivor,
  markKeyRetired,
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

type ReplacementCall = {
  tracker: DaemonDeathTracker
  reason: DaemonReplaceReason
  active: ActiveIncumbent
  evidence: ReplacementEvidence
  flushOrDeferEligibleTelemetry: (tracker: DaemonDeathTracker) => void
}

/** What the launch learned about the daemons it met. */
type ReplacementEvidence = {
  activeProvenReplaced: boolean
  otherProvenReplaced: boolean
  /** An incumbent retired itself without saying which one it was. */
  inferredSelfRetirement: boolean
  provenReplaced: ObservedIncarnation[]
}

function recordReplacedIncumbents({
  tracker,
  active,
  evidence
}: ReplacementCall): OnIncumbentReplacedCallback {
  return (incumbent, details) => {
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
    if (!incumbent) {
      evidence.inferredSelfRetirement = true
      return
    }
    const replaced = incarnationFromOwner(incumbent)
    evidence.provenReplaced.push(replaced)
    if (active.is(replaced)) {
      evidence.activeProvenReplaced = true
      retireProvenIncarnation(tracker, incumbent, {
        supersededCandidates: active.candidates,
        provenStopped: details?.provenStopped
      })
    } else {
      evidence.otherProvenReplaced = true
      retireProvenIncarnation(tracker, incumbent, {
        matchOnly: true,
        provenStopped: details?.provenStopped
      })
    }
  }
}

function commitInferredSelfRetirement(call: ReplacementCall, allowTelemetry: boolean): void {
  const { tracker, reason, active } = call
  const wasUnretired = active.isUnretired()
  const exitKind = active.exitKind()
  if (exitKind === 'clean') {
    active.consumeExit()
  }
  active.retireWithCandidates()
  if (!wasUnretired) {
    return
  }
  if (allowTelemetry) {
    recordPendingReplacement(tracker, reason, 0, active.incarnation)
    call.flushOrDeferEligibleTelemetry(tracker)
  } else if (active.incarnation && exitKind === 'unknown') {
    recordUncertainPredecessor(tracker, active.incarnation, { eligibleForFlush: false })
  }
}

/** Gives the active incumbent its one disposition after a launch that failed. */
function settleActiveAfterFailure(
  call: ReplacementCall,
  observedDuringCall: readonly ObservedIncarnation[],
  isNormalFailure: boolean
): void {
  const { tracker, active, evidence } = call
  if (evidence.activeProvenReplaced) {
    return
  }
  if (active.isConfirmedCrashed()) {
    recordPendingDeath(tracker, active.incarnation)
    return
  }
  if (evidence.inferredSelfRetirement) {
    commitInferredSelfRetirement(call, isNormalFailure)
    return
  }
  const { incarnation } = active
  const wasUnretired = active.isUnretired()
  if (wasUnretired && active.exitKind() === 'clean') {
    active.consumeExit()
    active.retireWithCandidates()
    return
  }
  if (evidence.otherProvenReplaced) {
    active.retireWithCandidates()
    if (wasUnretired && incarnation) {
      recordUncertainPredecessor(tracker, incarnation, { eligibleForFlush: isNormalFailure })
    }
    return
  }
  if (!incarnation) {
    return
  }
  if (!observedDuringCall.some((seen) => mayBeSuccessor(tracker, incarnation, seen))) {
    keepAsLastObservedLive(tracker, incarnation)
    return
  }
  const exitKind = active.exitKind()
  if (exitKind === 'clean') {
    active.consumeExit()
  }
  active.retireWithCandidates()
  if (wasUnretired && exitKind === 'unknown') {
    recordUncertainPredecessor(tracker, incarnation, { eligibleForFlush: isNormalFailure })
  }
}

function mayBeSuccessor(
  tracker: DaemonDeathTracker,
  incarnation: ObservedIncarnation,
  seen: ObservedIncarnation
): boolean {
  return (
    !sameObservedIncarnation(seen, incarnation) &&
    (isStrictlyOlderIncarnation(incarnation, seen, tracker.observedOrderByKey) ||
      seen.startedAtMs === null ||
      incarnation.startedAtMs === null ||
      seen.startedAtMs >= incarnation.startedAtMs)
  )
}

function keepAsLastObservedLive(
  tracker: DaemonDeathTracker,
  incarnation: ObservedIncarnation
): void {
  const isRetired = (item: ObservedIncarnation): boolean => tracker.retiredKeys.has(item.key ?? '')
  if (isRetired(incarnation)) {
    return
  }
  const live = tracker.lastObservedLive
  tracker.lastObservedLive =
    live && !isRetired(live)
      ? pickNewerCandidate(incarnation, live, tracker.observedOrderByKey)
      : incarnation
}

/** Gives the active incumbent its one disposition after a launch that left another daemon running. */
function settleActiveAfterSuccess(
  call: ReplacementCall,
  nextHandle: DaemonProcessHandle | null,
  next: ObservedIncarnation | null
): void {
  const { tracker, active, evidence } = call
  if (active.is(next) || evidence.activeProvenReplaced || !active.isUnretired()) {
    return
  }
  if (active.isConfirmedCrashed()) {
    recordPendingDeath(tracker, active.incarnation)
  } else if (evidence.inferredSelfRetirement) {
    commitInferredSelfRetirement(call, true)
  } else if (active.exitKind() === 'clean') {
    active.consumeExit()
    active.retireWithCandidates()
  } else if (next && !evidence.otherProvenReplaced && nextHandle?.adopted !== true) {
    recordPendingDeath(tracker, active.incarnation)
  } else if (next && active.incarnation) {
    recordUncertainPredecessor(tracker, active.incarnation, { eligibleForFlush: true })
  }
}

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

  const call: ReplacementCall = {
    tracker,
    reason,
    active: new ActiveIncumbent(tracker, activeBefore, priorCandidates),
    evidence: {
      activeProvenReplaced: false,
      otherProvenReplaced: false,
      inferredSelfRetirement: false,
      provenReplaced: []
    },
    flushOrDeferEligibleTelemetry
  }
  const observedDuringCall: ObservedIncarnation[] = []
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
      onIncumbentReplaced: recordReplacedIncumbents(call),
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
    // Dispose of the active one BEFORE rechecking other observed candidates so every incarnation has one disposition.
    settleActiveAfterFailure(call, observedDuringCall, isNormalFailure)
    recheckAbnormalIncarnations(
      tracker,
      [...pendingBefore, ...observedDuringCall],
      call.evidence.provenReplaced,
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
  // Dispose of the active one BEFORE rechecking other observed candidates so every incarnation gets one disposition.
  settleActiveAfterSuccess(call, nextHandle, nextInc)
  recheckAbnormalIncarnations(
    tracker,
    [...pendingBefore, ...observedDuringCall, tracker.lastObservedLive],
    call.evidence.provenReplaced,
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
