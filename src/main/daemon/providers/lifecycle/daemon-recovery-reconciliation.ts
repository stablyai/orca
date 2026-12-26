import type { DaemonReplaceReason } from '../../../../shared/telemetry/daemon-lifecycle-telemetry'
import { getDaemonExitClassification, takeLastDaemonExit } from '../../launch/daemon-exit-record'
import { trackDaemonReplaced } from '../../observability/daemon-lifecycle-event'
import type { DaemonPidOwner } from '../../endpoint/identity/daemon-endpoint-incarnation'
import type { DaemonSpawner } from '../../launch/daemon-spawner'
import type { DaemonEndpointIdentity } from '../../protocol/daemon-hello-protocol'
import * as death from './daemon-death-tracker'
import * as match from './daemon-incarnation-match'
import * as order from './daemon-incarnation-order'
import type { DaemonDeathTracker, ObservedIncarnation } from './daemon-incarnation-match'

const MAX_PENDING_REPLACEMENTS = 16

/** Track an exact restart target whose shutdown RPC was dispatched (and optionally acknowledged). */
export function recordPendingRestartStop(
  tracker: DaemonDeathTracker,
  identity: DaemonEndpointIdentity,
  acknowledged: boolean
): void {
  const target = match.incarnationFromIdentity(identity)
  if (!target || (target.key && tracker.retiredKeys.has(target.key))) {
    return
  }
  order.noteObservedOrder(tracker, target)
  const existing = tracker.pendingRestartStops.find((item) =>
    match.sameObservedIncarnation(item.target, target)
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
    const exitMatch = match.exitMatchForIncarnation(entry.target)
    const kind = getDaemonExitClassification(exitMatch)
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
      const hasPending = tracker.pending.some((item) =>
        match.sameObservedIncarnation(item, entry.target)
      )
      if (kind !== 'unknown') {
        takeLastDaemonExit(undefined, exitMatch)
        if (owner) {
          death.retireProvenIncarnation(tracker, owner, { matchOnly: true })
        }
      } else if (hasPending && owner) {
        // Suppress overlapping died_respawn telemetry without releasing the live launch guard until process exit is verified.
        death.retireProvenIncarnation(tracker, owner, {
          matchOnly: true,
          keepRestartStop: true,
          provenStopped: false
        })
      }
      continue
    }
    if (kind === 'clean') {
      takeLastDaemonExit(undefined, exitMatch)
      if (owner) {
        death.retireProvenIncarnation(tracker, owner, { matchOnly: true })
      }
    } else if (kind === 'abnormal') {
      tracker.pendingRestartStops = tracker.pendingRestartStops.filter(
        (item) => !match.sameObservedIncarnation(item.target, entry.target)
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
      (item) => !match.sameObservedIncarnation(item, incumbent)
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
    const exitMatch = match.exitMatchForIncarnation(candidate)
    const kind = getDaemonExitClassification(exitMatch)
    if (kind === 'abnormal') {
      // Preserve prior eligibility so a previously settled intermediate stays flushable across a later throttle.
      death.recordPendingDeath(tracker, candidate, {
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
  const targetInc = match.incarnationFromIdentity(identity ?? null)
  if (
    targetInc &&
    (!options?.exclude || !match.sameObservedIncarnation(targetInc, options.exclude)) &&
    (!targetInc.key || !tracker.retiredKeys.has(targetInc.key)) &&
    getDaemonExitClassification(match.exitMatchForIncarnation(targetInc)) === 'abnormal'
  ) {
    death.recordPendingDeath(tracker, targetInc, { eligibleForFlush: options?.eligibleForFlush })
  }
}

export const noteDaemonShutdownDispatched = (
  spawner: DaemonSpawner,
  identity: DaemonEndpointIdentity,
  options?: { acknowledged?: boolean }
): void =>
  recordPendingRestartStop(death.getDeathTracker(spawner), identity, options?.acknowledged === true)

/** Drop an unacknowledged shutdown dispatch once the target is proven to have survived or restart settled. */
export function clearUnackedPendingRestartStop(
  spawner: DaemonSpawner,
  identity: DaemonEndpointIdentity | null | undefined
): void {
  const target = match.incarnationFromIdentity(identity ?? null)
  if (!target) {
    return
  }
  const tracker = death.getDeathTracker(spawner)
  tracker.pendingRestartStops = tracker.pendingRestartStops.filter(
    (item) => item.acknowledged || !match.sameObservedIncarnation(item.target, target)
  )
}

export function noteDaemonIncarnationLeasedAtInit(
  spawner: DaemonSpawner,
  identity: DaemonEndpointIdentity | null | undefined
): void {
  const leased = match.incarnationFromIdentity(identity ?? null)
  const tracker = death.getDeathTracker(spawner)
  if (leased && (!leased.key || !tracker.retiredKeys.has(leased.key))) {
    order.noteObservedOrder(tracker, leased, true)
    order.recordUncertainPredecessor(tracker, leased, { eligibleForFlush: false })
  }
}

export const noteDaemonIncarnationRetiredByRestart = (
  spawner: DaemonSpawner,
  identity: DaemonPidOwner,
  options?: { matchOnly?: boolean; provenStopped?: boolean }
): void => death.retireProvenIncarnation(death.getDeathTracker(spawner), identity, options)

export const noteDaemonIncarnationProvenStopped = (
  spawner: DaemonSpawner,
  identity: DaemonPidOwner
): void => order.markIncarnationProvenStopped(death.getDeathTracker(spawner), identity)

export const isDaemonIncarnationProvenStopped = (
  spawner: DaemonSpawner,
  identity: DaemonPidOwner | null | undefined
): boolean => {
  const inc = identity ? match.incarnationFromOwner(identity) : null
  return Boolean(inc?.key && death.getDeathTracker(spawner).provenStoppedKeys.has(inc.key))
}

export const getKnownGuardOwner = (
  spawner: DaemonSpawner,
  identity?: DaemonEndpointIdentity | null
): DaemonPidOwner | null =>
  order.selectGuardOwner(
    match.incarnationFromHandle(spawner.getHandle()),
    match.incarnationFromIdentity(identity ?? null),
    death.getDeathTracker(spawner)
  )

export const noteDaemonUnprovenLiveOwner = (
  spawner: DaemonSpawner,
  identity: DaemonPidOwner
): void => order.noteUnprovenLiveOwner(death.getDeathTracker(spawner), identity)

export const noteDaemonIncarnationObservedLive = (
  spawner: DaemonSpawner,
  identity: DaemonEndpointIdentity
): void => death.observeDirectAuthenticatedLive(death.getDeathTracker(spawner), identity)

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
  const tracker = death.getDeathTracker(spawner)
  reconcilePendingRestartStops(tracker)
  queueUnretiredAbnormalTarget(tracker, identity)
}

export function createRestartCleanupHooks(
  spawner: DaemonSpawner,
  target: DaemonEndpointIdentity,
  onTargetStopped: () => void
) {
  return {
    targetConfirmedExited: isDaemonIncarnationProvenStopped(spawner, target),
    onShutdownRequested: () => noteDaemonShutdownDispatched(spawner, target),
    onShutdownAcknowledged: () =>
      noteDaemonShutdownDispatched(spawner, target, { acknowledged: true }),
    onShutdownAccepted: () =>
      death.retireProvenIncarnation(death.getDeathTracker(spawner), target, {
        provenStopped: false
      }),
    onLiveOwnerObserved: (owner: DaemonPidOwner) => noteDaemonUnprovenLiveOwner(spawner, owner),
    onTargetStopped
  }
}

/** Re-enable flush eligibility for pending deaths that inherited it from an uncertain predecessor once abnormal exit arrives. */
export function promoteEligibleAbnormalPending(tracker: DaemonDeathTracker): void {
  for (const item of tracker.pending) {
    if (
      item.eligibleOnAbnormalExit === true &&
      item.eligibleForFlush !== true &&
      getDaemonExitClassification(match.exitMatchForIncarnation(item)) === 'abnormal'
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
      const exitMatch = match.exitMatchForIncarnation(incumbent)
      if (getDaemonExitClassification(exitMatch) === 'abnormal') {
        death.recordPendingDeath(tracker, incumbent, { eligibleForFlush: true })
        death.emitPendingDeaths(tracker, { eligibleOnly: true })
        continue
      }
      if (takeLastDaemonExit(undefined, exitMatch) !== null) {
        order.markIncarnationProvenStopped(tracker, incumbent)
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
      (survivor && match.sameObservedIncarnation(candidate, survivor)) ||
      provenReplaced.some((item) => match.sameObservedIncarnation(item, candidate)) ||
      (candidate.key && tracker.retiredKeys.has(candidate.key))
    ) {
      continue
    }
    const kind = getDaemonExitClassification(match.exitMatchForIncarnation(candidate))
    if (kind === 'abnormal') {
      death.recordPendingDeath(tracker, candidate, {
        eligibleForFlush: options?.eligibleForFlush === true
      })
    } else if (kind === 'unknown' && (survivor !== null || options?.retainSuperseded === true)) {
      // Retain any unconfirmed candidate superseded by a survivor or from a failed lease for late exit evidence.
      order.recordUncertainPredecessor(tracker, candidate, {
        eligibleForFlush: options?.eligibleForFlush === true
      })
    }
  }
}
