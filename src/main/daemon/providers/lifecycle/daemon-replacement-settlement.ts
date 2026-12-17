import type { DaemonReplaceReason } from '../../../../shared/telemetry/daemon-lifecycle-telemetry'
import type { DaemonPidOwner } from '../../endpoint/identity/daemon-endpoint-incarnation'
import { takeDaemonAdoptionLeaseRelease } from '../../launch/daemon-endpoint-adoption'
import {
  getDaemonExitClassification,
  takeLastDaemonExit,
  type DaemonExitClassification
} from '../../launch/daemon-exit-record'
import { DaemonCrashLoopError } from '../../launch/daemon-respawn-throttle'
import type { DaemonSpawner } from '../../launch/daemon-spawner'
import { trackDaemonReplaced } from '../../observability/daemon-lifecycle-event'
import type { DaemonEndpointIdentity } from '../../protocol/daemon-hello-protocol'
import {
  dropReadoptedSurvivor,
  markKeyRetired,
  markPendingEligibleForFlush,
  recordPendingDeath,
  retireAttributedIncumbents,
  retireProvenIncarnation,
  reviveObservedIncarnation,
  selectActiveIncarnation,
  type DaemonDeathTracker
} from './daemon-death-tracker'
import {
  incarnationFromHandle,
  incarnationFromIdentity,
  incarnationFromOwner,
  pickNewerCandidate,
  sameObservedIncarnation
} from './daemon-incarnation-match'

const MAX_PENDING_REPLACEMENTS = 16

/** Distinguish real abort/uninstall cancellation errors from unrelated ordinary launch failures. */
export function isLaunchCancellationError(error: unknown, launchSignal: AbortSignal): boolean {
  if (error instanceof Error && error.name === 'AbortError') {
    return true
  }
  if (launchSignal.aborted) {
    if (error === launchSignal.reason) {
      return true
    }
    if (
      error instanceof Error &&
      launchSignal.reason instanceof Error &&
      error.message === launchSignal.reason.message
    ) {
      return true
    }
  }
  return error instanceof Error && error.message === 'Provider startup canceled during uninstall'
}

export function emitPendingReplacements(tracker: DaemonDeathTracker): void {
  if (tracker.pendingReplacements.length === 0) {
    return
  }
  for (const item of tracker.pendingReplacements.splice(0)) {
    try {
      trackDaemonReplaced(item.reason, item.liveSessionCount)
    } catch {
      // Telemetry must never reject a completed recovery or drop its adoption lease.
    }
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
  const handleBefore = incarnationFromHandle(spawner.getHandle())
  const observedBefore = tracker.lastObservedLive
  const authBefore = incarnationFromIdentity(getLastAuthenticatedIdentity?.() ?? null)
  const activeBefore = selectActiveIncarnation(handleBefore, authBefore, tracker)
  const priorCandidates = [activeBefore, handleBefore, observedBefore, authBefore]

  const activeExitKind = (): DaemonExitClassification =>
    activeBefore
      ? getDaemonExitClassification({
          pid: activeBefore.pid,
          launchNonce: activeBefore.nonce,
          startedAtMs: activeBefore.startedAtMs
        })
      : 'unknown'
  const isActiveUnretired = (): boolean =>
    activeBefore !== null && (!activeBefore.key || !tracker.retiredKeys.has(activeBefore.key))
  const isActiveConfirmedCrashed = (): boolean =>
    isActiveUnretired() &&
    (tracker.pending.some((item) => sameObservedIncarnation(item, activeBefore!)) ||
      activeExitKind() === 'abnormal')
  const consumeActiveExit = (): void => {
    if (activeBefore) {
      takeLastDaemonExit(undefined, {
        pid: activeBefore.pid,
        launchNonce: activeBefore.nonce,
        startedAtMs: activeBefore.startedAtMs
      })
    }
  }
  const commitInferredSelfRetirement = (allowTelemetry: boolean): void => {
    const hadUnretiredActive = isActiveUnretired()
    consumeActiveExit()
    retireAttributedIncumbents(tracker, priorCandidates)
    if (allowTelemetry && hadUnretiredActive) {
      tracker.pendingReplacements.push({ reason, liveSessionCount: 0 })
      while (tracker.pendingReplacements.length > MAX_PENDING_REPLACEMENTS) {
        tracker.pendingReplacements.shift()
      }
      flushOrDeferEligibleTelemetry(tracker)
    }
  }

  let activeBeforeProvenReplaced = false
  let provenOtherReplaced = false
  let inferredSelfRetirement = false
  const onIncumbentReplaced = (incumbent: DaemonPidOwner | null): void => {
    if (incumbent) {
      const incumbentInc = incarnationFromOwner(incumbent)
      if (activeBefore && sameObservedIncarnation(activeBefore, incumbentInc)) {
        activeBeforeProvenReplaced = true
        retireProvenIncarnation(tracker, incumbent, { supersededCandidates: priorCandidates })
      } else {
        provenOtherReplaced = true
        retireProvenIncarnation(tracker, incumbent, { matchOnly: true })
      }
      return
    }
    inferredSelfRetirement = true
  }

  try {
    // Preserve the live handle if throttled so a subsequent death is still observed.
    await spawner.ensureRunning(undefined, undefined, undefined, {
      clearHandleOnAdmit: true,
      replaceReason: reason,
      onIncumbentReplaced
    })
  } catch (error) {
    const isNormalFailure =
      !(error instanceof DaemonCrashLoopError) &&
      !isLaunchCancellationError(error, launchSignal) &&
      spawner.getShutdownGeneration() === entryShutdownGen
    if (!activeBeforeProvenReplaced && isActiveConfirmedCrashed()) {
      recordPendingDeath(tracker, activeBefore)
      if (isNormalFailure) {
        markPendingEligibleForFlush(tracker)
        flushOrDeferEligibleTelemetry(tracker)
      }
    } else if (!activeBeforeProvenReplaced && inferredSelfRetirement) {
      commitInferredSelfRetirement(isNormalFailure)
    } else if (
      !activeBeforeProvenReplaced &&
      (provenOtherReplaced || (isActiveUnretired() && activeExitKind() === 'clean'))
    ) {
      consumeActiveExit()
      retireAttributedIncumbents(tracker, priorCandidates)
    } else if (
      !activeBeforeProvenReplaced &&
      activeBefore &&
      !tracker.retiredKeys.has(activeBefore.key ?? '')
    ) {
      const currentLive =
        tracker.lastObservedLive && !tracker.retiredKeys.has(tracker.lastObservedLive.key ?? '')
          ? tracker.lastObservedLive
          : null
      tracker.lastObservedLive = currentLive
        ? pickNewerCandidate(activeBefore, currentLive)
        : activeBefore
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
  const sameAsActive =
    activeBefore !== null && nextInc !== null && sameObservedIncarnation(activeBefore, nextInc)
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
    }
  }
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
