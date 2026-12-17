import { getDaemonExitClassification, takeLastDaemonExit } from '../../launch/daemon-exit-record'
import { trackDaemonReplaced } from '../../observability/daemon-lifecycle-event'
import { emitPendingDeaths, recordPendingDeath } from './daemon-death-tracker'
import {
  exitMatchForIncarnation,
  recordUncertainPredecessor,
  sameObservedIncarnation,
  type DaemonDeathTracker,
  type ObservedIncarnation
} from './daemon-incarnation-match'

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
      recordPendingDeath(tracker, candidate, options)
    } else if (kind === 'clean') {
      takeLastDaemonExit(undefined, match)
    } else {
      stillUncertain.push(candidate)
    }
  }
  tracker.uncertainPredecessors = stillUncertain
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

/** Recheck pending, active, or newly observed incarnations for confirmed abnormal exits at settlement. */
export function recheckAbnormalIncarnations(
  tracker: DaemonDeathTracker,
  candidates: readonly (ObservedIncarnation | null)[],
  provenReplaced: readonly ObservedIncarnation[],
  survivor: ObservedIncarnation | null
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
    const match = exitMatchForIncarnation(candidate)
    const kind = getDaemonExitClassification(match)
    if (kind === 'abnormal') {
      recordPendingDeath(tracker, candidate)
    } else if (kind === 'clean') {
      takeLastDaemonExit(undefined, match)
    } else if (
      survivor &&
      !tracker.pending.some((item) => sameObservedIncarnation(item, candidate))
    ) {
      recordUncertainPredecessor(tracker, candidate)
    }
  }
}
