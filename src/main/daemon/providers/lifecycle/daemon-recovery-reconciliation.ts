import type { DaemonReplaceReason } from '../../../../shared/telemetry/daemon-lifecycle-telemetry'
import { getDaemonExitClassification, takeLastDaemonExit } from '../../launch/daemon-exit-record'
import { trackDaemonReplaced } from '../../observability/daemon-lifecycle-event'
import type { DaemonSpawner } from '../../launch/daemon-spawner'
import type { DaemonEndpointIdentity } from '../../protocol/daemon-hello-protocol'
import {
  emitPendingDeaths,
  getDeathTracker,
  recordPendingDeath,
  retireProvenIncarnation
} from './daemon-death-tracker'
import {
  exitMatchForIncarnation,
  incarnationFromIdentity,
  markIncarnationProvenStopped,
  noteObservedOrder,
  recordUncertainPredecessor,
  sameObservedIncarnation,
  type DaemonDeathTracker,
  type ObservedIncarnation
} from './daemon-incarnation-match'

const MAX_PENDING_REPLACEMENTS = 16

/** Track an exact restart target whose shutdown RPC was dispatched (and optionally acknowledged). */
export function recordPendingRestartStop(
  tracker: DaemonDeathTracker,
  identity: DaemonEndpointIdentity,
  acknowledged: boolean
): void {
  const target = incarnationFromIdentity(identity)
  if (!target || (target.key && tracker.retiredKeys.has(target.key))) {
    return
  }
  noteObservedOrder(tracker, target)
  const existing = tracker.pendingRestartStops.find((item) =>
    sameObservedIncarnation(item.target, target)
  )
  if (existing) {
    existing.acknowledged = existing.acknowledged || acknowledged
    return
  }
  tracker.pendingRestartStops.push({ target, acknowledged })
  while (tracker.pendingRestartStops.length > MAX_PENDING_REPLACEMENTS) {
    tracker.pendingRestartStops.shift()
  }
}

/** Reconcile exact dispatched/acknowledged restart targets once their watched exit or disconnect arrives. */
export function reconcilePendingRestartStops(tracker: DaemonDeathTracker): void {
  if (tracker.pendingRestartStops.length === 0) {
    return
  }
  const entries = tracker.pendingRestartStops.slice()
  for (const entry of entries) {
    const match = exitMatchForIncarnation(entry.target)
    const kind = getDaemonExitClassification(match)
    const owner =
      entry.target.identity ??
      (entry.target.pid !== null
        ? {
            pid: entry.target.pid,
            startedAtMs: entry.target.startedAtMs,
            launchNonce: entry.target.nonce
          }
        : null)
    if (entry.acknowledged) {
      const hasPending = tracker.pending.some((item) => sameObservedIncarnation(item, entry.target))
      if (kind !== 'unknown') {
        takeLastDaemonExit(undefined, match)
        if (owner) {
          retireProvenIncarnation(tracker, owner, { matchOnly: true })
        }
      } else if (hasPending && owner) {
        // Suppress overlapping died_respawn telemetry without releasing the live launch guard until process exit is verified.
        retireProvenIncarnation(tracker, owner, {
          matchOnly: true,
          keepRestartStop: true,
          provenStopped: false
        })
      }
      continue
    }
    if (kind === 'clean') {
      takeLastDaemonExit(undefined, match)
      if (owner) {
        retireProvenIncarnation(tracker, owner, { matchOnly: true })
      }
    } else if (kind === 'abnormal') {
      tracker.pendingRestartStops = tracker.pendingRestartStops.filter(
        (item) => !sameObservedIncarnation(item.target, entry.target)
      )
    }
  }
}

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

export function noteDaemonShutdownDispatched(
  spawner: DaemonSpawner,
  identity: DaemonEndpointIdentity,
  options?: { acknowledged?: boolean }
): void {
  recordPendingRestartStop(getDeathTracker(spawner), identity, options?.acknowledged === true)
}

/** Drop an unacknowledged shutdown dispatch once the target is proven to have survived or restart settled. */
export function clearUnackedPendingRestartStop(
  spawner: DaemonSpawner,
  identity: DaemonEndpointIdentity | null | undefined
): void {
  const target = incarnationFromIdentity(identity ?? null)
  if (!target) {
    return
  }
  const tracker = getDeathTracker(spawner)
  tracker.pendingRestartStops = tracker.pendingRestartStops.filter(
    (item) => item.acknowledged || !sameObservedIncarnation(item.target, target)
  )
}

export function noteDaemonIncarnationLeasedAtInit(
  spawner: DaemonSpawner,
  identity: DaemonEndpointIdentity | null | undefined
): void {
  const leased = incarnationFromIdentity(identity ?? null)
  const tracker = getDeathTracker(spawner)
  if (leased && (!leased.key || !tracker.retiredKeys.has(leased.key))) {
    noteObservedOrder(tracker, leased, true)
    recordUncertainPredecessor(tracker, leased, { eligibleForFlush: false })
  }
}

export function hasWatchedDaemonExit(identity: DaemonEndpointIdentity): boolean {
  return (
    getDaemonExitClassification({
      pid: identity.pid,
      launchNonce: identity.launchNonce,
      startedAtMs: identity.startedAtMs
    }) !== 'unknown'
  )
}

export function noteDaemonIncarnationStoppedByRestart(
  spawner: DaemonSpawner,
  identity: DaemonEndpointIdentity
): void {
  const tracker = getDeathTracker(spawner)
  reconcilePendingRestartStops(tracker)
  queueUnretiredAbnormalTarget(tracker, identity)
}

export function createRestartCleanupHooks(
  spawner: DaemonSpawner,
  target: DaemonEndpointIdentity,
  onTargetStopped: () => void
) {
  return {
    onShutdownRequested: () => noteDaemonShutdownDispatched(spawner, target),
    onShutdownAcknowledged: () =>
      noteDaemonShutdownDispatched(spawner, target, { acknowledged: true }),
    onShutdownAccepted: () =>
      retireProvenIncarnation(getDeathTracker(spawner), target, { provenStopped: false }),
    onTargetStopped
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
      if (takeLastDaemonExit(undefined, match) !== null) {
        markIncarnationProvenStopped(tracker, incumbent)
      }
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
      recordPendingDeath(tracker, candidate, {
        eligibleForFlush: options?.eligibleForFlush === true
      })
    } else if (kind === 'unknown' && (survivor !== null || options?.retainSuperseded === true)) {
      // Retain any unconfirmed candidate superseded by a survivor or from a failed lease for late exit evidence.
      recordUncertainPredecessor(tracker, candidate, {
        eligibleForFlush: options?.eligibleForFlush === true
      })
    }
  }
}
