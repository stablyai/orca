import type { DaemonPidOwner } from '../../endpoint/identity/daemon-endpoint-incarnation'
import { trackDaemonRespawnRefused } from '../../observability/daemon-lifecycle-event'
import {
  incarnationFromOwner,
  ownerFromIncarnation,
  sameObservedIncarnation,
  type DaemonDeathTracker,
  type ObservedIncarnation
} from './daemon-incarnation-match'

const MAX_RETIRED_INCARNATIONS = 64
const MAX_UNPROVEN_GUARDS = 16

function addCappedKey(keys: Set<string>, key: string | null): void {
  if (!key) {
    return
  }
  keys.delete(key)
  keys.add(key)
  while (keys.size > MAX_RETIRED_INCARNATIONS) {
    const oldest = keys.values().next().value
    if (oldest !== undefined) {
      keys.delete(oldest)
    }
  }
}

export const markKeyRetired = (tracker: DaemonDeathTracker, key: string | null): void =>
  addCappedKey(tracker.retiredKeys, key)

export const markKeyProvenStopped = (tracker: DaemonDeathTracker, key: string | null): void =>
  addCappedKey(tracker.provenStoppedKeys, key)

export function markIncarnationProvenStopped(
  tracker: DaemonDeathTracker,
  target: DaemonPidOwner | ObservedIncarnation | null | undefined
): void {
  if (!target) {
    return
  }
  const inc = 'key' in target ? target : incarnationFromOwner(target)
  markKeyProvenStopped(tracker, inc.key)
  tracker.unprovenGuards = tracker.unprovenGuards.filter(
    (item) => !sameObservedIncarnation(item, inc)
  )
}

export function retainUnprovenGuard(
  tracker: DaemonDeathTracker,
  candidate: ObservedIncarnation
): void {
  if (candidate.pid === null || (candidate.key && tracker.provenStoppedKeys.has(candidate.key))) {
    return
  }
  const idx = tracker.unprovenGuards.findIndex((item) => sameObservedIncarnation(item, candidate))
  if (idx !== -1) {
    tracker.unprovenGuards[idx] = pickNewerCandidate(
      tracker.unprovenGuards[idx],
      candidate,
      tracker.observedOrderByKey
    )
    return
  }
  tracker.unprovenGuards.push(candidate)
  while (tracker.unprovenGuards.length > MAX_UNPROVEN_GUARDS) {
    tracker.unprovenGuards.shift()
  }
}

export function noteUnprovenLiveOwner(
  tracker: DaemonDeathTracker,
  owner: DaemonPidOwner | null | undefined
): void {
  if (!owner) {
    return
  }
  const inc = incarnationFromOwner(owner)
  if (inc.key && tracker.provenStoppedKeys.has(inc.key)) {
    return
  }
  // Never outrank a live successor authenticated during the in-flight recovery.
  const hasNewerAuthDuringCall =
    inc.key !== null &&
    !tracker.observedOrderByKey.has(inc.key) &&
    (tracker.observedDuringRecovery?.length ?? 0) > 0 &&
    !tracker.observedDuringRecovery!.some((item) => sameObservedIncarnation(item, inc))
  if (hasNewerAuthDuringCall && inc.key) {
    let minOrder = tracker.observationSeq
    for (const obs of tracker.observedDuringRecovery!) {
      const order = obs.key ? tracker.observedOrderByKey.get(obs.key) : undefined
      if (order !== undefined && order < minOrder) {
        minOrder = order
      }
    }
    tracker.observedOrderByKey.set(inc.key, minOrder - 1)
  } else {
    noteObservedOrder(tracker, inc)
  }
  retainUnprovenGuard(tracker, inc)
}

export function noteObservedOrder(
  tracker: DaemonDeathTracker,
  inc: ObservedIncarnation | null | undefined,
  bump = false
): void {
  const key = inc?.key
  if (!key) {
    return
  }
  const existing = tracker.observedOrderByKey.get(key)
  const seq = bump || existing === undefined ? ++tracker.observationSeq : existing
  tracker.observedOrderByKey.delete(key)
  tracker.observedOrderByKey.set(key, seq)
  while (tracker.observedOrderByKey.size > MAX_RETIRED_INCARNATIONS) {
    const oldest = tracker.observedOrderByKey.keys().next().value
    if (oldest !== undefined) {
      tracker.observedOrderByKey.delete(oldest)
    }
  }
}

export function isNotNewerIncarnation(
  left: ObservedIncarnation,
  right: ObservedIncarnation,
  observedOrderByKey?: ReadonlyMap<string, number>
): boolean {
  const leftOrder = left.key ? observedOrderByKey?.get(left.key) : undefined
  const rightOrder = right.key ? observedOrderByKey?.get(right.key) : undefined
  if (leftOrder !== undefined && rightOrder !== undefined && leftOrder !== rightOrder) {
    return leftOrder < rightOrder
  }
  return (
    left.startedAtMs === null || right.startedAtMs === null || left.startedAtMs <= right.startedAtMs
  )
}

export function isStrictlyOlderIncarnation(
  left: ObservedIncarnation,
  right: ObservedIncarnation,
  observedOrderByKey?: ReadonlyMap<string, number>
): boolean {
  const leftOrder = left.key ? observedOrderByKey?.get(left.key) : undefined
  const rightOrder = right.key ? observedOrderByKey?.get(right.key) : undefined
  if (leftOrder !== undefined && rightOrder !== undefined && leftOrder !== rightOrder) {
    return leftOrder < rightOrder
  }
  return (
    left.startedAtMs !== null && right.startedAtMs !== null && left.startedAtMs < right.startedAtMs
  )
}

export function pickNewerCandidate(
  left: ObservedIncarnation,
  right: ObservedIncarnation,
  observedOrderByKey?: ReadonlyMap<string, number>
): ObservedIncarnation {
  if (sameObservedIncarnation(left, right)) {
    const supersededKeys = [
      ...new Set([...(left.supersededKeys ?? []), ...(right.supersededKeys ?? [])])
    ]
    return {
      key: left.key ?? right.key,
      nonce: left.nonce ?? right.nonce,
      pid: left.pid ?? right.pid,
      startedAtMs: left.startedAtMs ?? right.startedAtMs,
      identity: left.identity ?? right.identity,
      adopted: left.adopted && right.adopted,
      ...(supersededKeys.length > 0 ? { supersededKeys } : {})
    }
  }
  const leftOrder = left.key ? observedOrderByKey?.get(left.key) : undefined
  const rightOrder = right.key ? observedOrderByKey?.get(right.key) : undefined
  const preferRight =
    leftOrder !== undefined && rightOrder !== undefined && leftOrder !== rightOrder
      ? rightOrder > leftOrder
      : left.startedAtMs !== null && right.startedAtMs !== null
        ? right.startedAtMs > left.startedAtMs
        : left.startedAtMs === null && (left.adopted || !left.nonce)
  const [newer, older] = preferRight ? [right, left] : [left, right]
  const supersededKeys = [
    ...new Set([
      ...(newer.supersededKeys ?? []),
      ...(older.supersededKeys ?? []),
      ...(older.key ? [older.key] : [])
    ])
  ]
  return { ...newer, ...(supersededKeys.length > 0 ? { supersededKeys } : {}) }
}

/**
 * Pick the newest owner this session saw alive, skipping proven-stopped incarnations. Telemetry
 * queues are bookkeeping for events and never veto a launch.
 */
export function selectGuardOwner(
  handleInc: ObservedIncarnation | null,
  authInc: ObservedIncarnation | null,
  tracker: DaemonDeathTracker
): DaemonPidOwner | null {
  const candidates = [
    handleInc,
    tracker.lastObservedLive,
    ...tracker.unprovenGuards,
    authInc
  ].filter(
    (item): item is ObservedIncarnation =>
      item !== null && item.pid !== null && (!item.key || !tracker.provenStoppedKeys.has(item.key))
  )
  if (candidates.length === 0) {
    return null
  }
  const chosen = candidates.reduce((acc, next) =>
    pickNewerCandidate(acc, next, tracker.observedOrderByKey)
  )
  noteObservedOrder(tracker, chosen)
  retainUnprovenGuard(tracker, chosen)
  return ownerFromIncarnation(chosen)
}

export function recordUncertainPredecessor(
  tracker: DaemonDeathTracker,
  incarnation: ObservedIncarnation,
  options?: { eligibleForFlush?: boolean; maxItems?: number }
): void {
  // Enforce a single telemetry disposition per incarnation across all queues.
  if (
    tracker.pending.some((item) => sameObservedIncarnation(item, incarnation)) ||
    tracker.pendingReplacements.some(
      (item) => item.incumbent && sameObservedIncarnation(item.incumbent, incarnation)
    )
  ) {
    return
  }
  const existing = tracker.uncertainPredecessors.find((item) =>
    sameObservedIncarnation(item, incarnation)
  )
  if (existing) {
    if (options?.eligibleForFlush) {
      existing.eligibleForFlush = true
    }
    return
  }
  noteObservedOrder(tracker, incarnation)
  tracker.uncertainPredecessors.push({
    ...incarnation,
    eligibleForFlush: options?.eligibleForFlush === true
  })
  const limit = options?.maxItems ?? 16
  while (tracker.uncertainPredecessors.length > limit) {
    tracker.uncertainPredecessors.shift()
  }
}

/** Count an ownership-refused respawn once per outage, since a refused launch emits no `died_respawn`. */
export function noteRespawnOutcome(tracker: DaemonDeathTracker, refused: boolean): void {
  if (!refused) {
    tracker.respawnRefusalReported = false
  } else if (!tracker.respawnRefusalReported) {
    tracker.respawnRefusalReported = true
    trackDaemonRespawnRefused('owner_unconfirmed')
  }
}
