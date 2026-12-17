import type { DaemonReplaceReason } from '../../../../shared/telemetry/daemon-lifecycle-telemetry'
import { getDaemonExitClassification, takeLastDaemonExit } from '../../launch/daemon-exit-record'
import { trackDaemonReplaced } from '../../observability/daemon-lifecycle-event'
import type { DaemonEndpointIdentity } from '../../protocol/daemon-hello-protocol'
import { emitPendingDeaths, recordPendingDeath } from './daemon-death-tracker'
import {
  exitMatchForIncarnation,
  incarnationFromIdentity,
  recordUncertainPredecessor,
  sameObservedIncarnation,
  type DaemonDeathTracker,
  type ObservedIncarnation
} from './daemon-incarnation-match'

const MAX_PENDING_REPLACEMENTS = 16

export function markPendingEligibleForFlush(tracker: DaemonDeathTracker): void {
  for (const item of tracker.pending) {
    item.eligibleForFlush = true
  }
  for (const item of tracker.uncertainPredecessors) {
    item.eligibleForFlush = true
  }
}

/** Queue one deferred inferred replacement and drop any uncertain entry for the same incarnation. */
export function recordPendingReplacement(
  tracker: DaemonDeathTracker,
  reason: DaemonReplaceReason,
  liveSessionCount: number | null,
  incumbent: ObservedIncarnation | null
): void {
  if (incumbent) {
    tracker.uncertainPredecessors = tracker.uncertainPredecessors.filter(
      (item) => !sameObservedIncarnation(item, incumbent)
    )
  }
  tracker.pendingReplacements.push({ reason, liveSessionCount, incumbent })
  while (tracker.pendingReplacements.length > MAX_PENDING_REPLACEMENTS) {
    tracker.pendingReplacements.shift()
  }
}

/** Promote any uncertain superseded predecessor whose abnormal exit arrived before retry, veto, or commit. */
export function promoteConfirmedUncertainPredecessors(
  tracker: DaemonDeathTracker,
  options?: { eligibleForFlush?: boolean }
): void {
  if (tracker.uncertainPredecessors.length === 0) {
    return
  }
  const stillUncertain: ObservedIncarnation[] = []
  for (const candidate of tracker.uncertainPredecessors) {
    const match = exitMatchForIncarnation(candidate)
    const kind = getDaemonExitClassification(match)
    if (kind === 'abnormal') {
      // Preserve prior eligibility so a previously settled intermediate stays flushable across a later throttle.
      recordPendingDeath(tracker, candidate, {
        eligibleForFlush: candidate.eligibleForFlush === true || options?.eligibleForFlush === true
      })
    } else if (kind !== 'clean') {
      stillUncertain.push(candidate)
    }
  }
  tracker.uncertainPredecessors = stillUncertain
}

/** Queue a verified abnormal death for an unretired restart target (distinct from any committed successor). */
export function queueUnretiredAbnormalTarget(
  tracker: DaemonDeathTracker,
  identity: DaemonEndpointIdentity | null | undefined,
  options?: { exclude?: ObservedIncarnation | null; eligibleForFlush?: boolean }
): void {
  const targetInc = incarnationFromIdentity(identity ?? null)
  if (
    targetInc &&
    (!options?.exclude || !sameObservedIncarnation(targetInc, options.exclude)) &&
    (!targetInc.key || !tracker.retiredKeys.has(targetInc.key)) &&
    getDaemonExitClassification(exitMatchForIncarnation(targetInc)) === 'abnormal'
  ) {
    recordPendingDeath(tracker, targetInc, { eligibleForFlush: options?.eligibleForFlush })
  }
}

/** Re-enable flush eligibility for pending deaths that inherited it from an uncertain predecessor once abnormal exit arrives. */
export function promoteEligibleAbnormalPending(tracker: DaemonDeathTracker): void {
  for (const item of tracker.pending) {
    if (
      item.eligibleOnAbnormalExit === true &&
      item.eligibleForFlush !== true &&
      getDaemonExitClassification(exitMatchForIncarnation(item)) === 'abnormal'
    ) {
      item.eligibleForFlush = true
    }
  }
}

export function emitPendingReplacements(tracker: DaemonDeathTracker): void {
  if (tracker.pendingReplacements.length === 0) {
    return
  }
  for (const item of tracker.pendingReplacements.splice(0)) {
    const incumbent = item.incumbent
    if (incumbent) {
      const match = exitMatchForIncarnation(incumbent)
      if (getDaemonExitClassification(match) === 'abnormal') {
        recordPendingDeath(tracker, incumbent, { eligibleForFlush: true })
        emitPendingDeaths(tracker, { eligibleOnly: true })
        continue
      }
      takeLastDaemonExit(undefined, match)
    }
    try {
      trackDaemonReplaced(item.reason, item.liveSessionCount)
    } catch {
      // Telemetry must never reject a completed recovery or drop its adoption lease.
    }
  }
}

/** Recheck pending, active, or newly observed incarnations for confirmed abnormal exits without consuming clean exits. */
export function recheckAbnormalIncarnations(
  tracker: DaemonDeathTracker,
  candidates: readonly (ObservedIncarnation | null)[],
  provenReplaced: readonly ObservedIncarnation[],
  survivor: ObservedIncarnation | null,
  options?: { eligibleForFlush?: boolean; retainSuperseded?: boolean }
): void {
  for (const candidate of candidates) {
    if (
      !candidate ||
      (survivor && sameObservedIncarnation(candidate, survivor)) ||
      provenReplaced.some((item) => sameObservedIncarnation(item, candidate)) ||
      (candidate.key && tracker.retiredKeys.has(candidate.key))
    ) {
      continue
    }
    const kind = getDaemonExitClassification(exitMatchForIncarnation(candidate))
    if (kind === 'abnormal') {
      recordPendingDeath(tracker, candidate)
    } else if (kind === 'unknown' && (survivor !== null || options?.retainSuperseded === true)) {
      // Retain any unconfirmed candidate superseded by a survivor or from a failed lease for late exit evidence.
      recordUncertainPredecessor(tracker, candidate, {
        eligibleForFlush: options?.eligibleForFlush === true
      })
    }
  }
}
