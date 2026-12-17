import { isHostStoppingOrShuttingDown } from '../../../startup/quit/host-shutdown-state'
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

function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === 'AbortError'
}

export async function runIntentionalDaemonReplacement(params: {
  spawner: DaemonSpawner
  tracker: DaemonDeathTracker
  reason: DaemonReplaceReason
  entryShutdownGen: number
  launchSignal: AbortSignal
  getLastAuthenticatedIdentity?: () => DaemonEndpointIdentity | null
  flushOrDeferEligibleDeaths: (tracker: DaemonDeathTracker) => void
}): Promise<(() => void) | undefined> {
  const {
    spawner,
    tracker,
    reason,
    entryShutdownGen,
    launchSignal,
    getLastAuthenticatedIdentity,
    flushOrDeferEligibleDeaths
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
  const commitInferredSelfRetirement = (emitTelemetry: boolean): void => {
    const hadUnretiredActive = isActiveUnretired()
    consumeActiveExit()
    retireAttributedIncumbents(tracker, priorCandidates)
    if (emitTelemetry && hadUnretiredActive) {
      try {
        trackDaemonReplaced(reason, 0)
      } catch {
        // Telemetry must never reject a completed recovery or drop its adoption lease.
      }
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
      !launchSignal.aborted &&
      !isAbortError(error) &&
      spawner.getShutdownGeneration() === entryShutdownGen
    if (!activeBeforeProvenReplaced && isActiveConfirmedCrashed()) {
      recordPendingDeath(tracker, activeBefore)
      if (isNormalFailure) {
        markPendingEligibleForFlush(tracker)
        flushOrDeferEligibleDeaths(tracker)
      }
    } else if (!activeBeforeProvenReplaced && inferredSelfRetirement) {
      commitInferredSelfRetirement(isNormalFailure && !isHostStoppingOrShuttingDown())
    } else if (!activeBeforeProvenReplaced && isActiveUnretired() && activeExitKind() === 'clean') {
      consumeActiveExit()
      retireAttributedIncumbents(tracker, priorCandidates)
    } else if (
      !activeBeforeProvenReplaced &&
      !provenOtherReplaced &&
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
      commitInferredSelfRetirement(!isHostStoppingOrShuttingDown())
    } else if (activeExitKind() === 'clean') {
      consumeActiveExit()
      retireAttributedIncumbents(tracker, priorCandidates)
    } else if (nextInc && !provenOtherReplaced && nextHandle?.adopted !== true) {
      recordPendingDeath(tracker, activeBefore)
    }
  }
  markPendingEligibleForFlush(tracker)
  flushOrDeferEligibleDeaths(tracker)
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
