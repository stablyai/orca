import type { DaemonPidOwner } from '../../endpoint/identity/daemon-endpoint-incarnation'
import {
  incarnationFromOwner,
  ownerFromIncarnation,
  sameObservedIncarnation,
  type DaemonDeathTracker,
  type ObservedIncarnation
} from './daemon-incarnation-match'

const MAX_RETIRED_INCARNATIONS = 64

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
  if (tracker.lastUnprovenGuard && sameObservedIncarnation(tracker.lastUnprovenGuard, inc)) {
    tracker.lastUnprovenGuard = null
  }
}

export function retainUnprovenGuard(
  tracker: DaemonDeathTracker,
  candidate: ObservedIncarnation
): void {
  if (candidate.pid === null || (candidate.key && tracker.provenStoppedKeys.has(candidate.key))) {
    return
  }
  const prev =
    tracker.lastUnprovenGuard &&
    (!tracker.lastUnprovenGuard.key ||
      !tracker.provenStoppedKeys.has(tracker.lastUnprovenGuard.key))
      ? tracker.lastUnprovenGuard
      : null
  tracker.lastUnprovenGuard = prev
    ? pickNewerCandidate(prev, candidate, tracker.observedOrderByKey)
    : candidate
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
  // Never bump an older incumbent above a successor authenticated during the wait; only assign order if unseen.
  noteObservedOrder(tracker, inc)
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

/** Pick the newest known-live owner independently of telemetry retirement, skipping only proven-stopped incarnations. */
export function selectGuardOwner(
  handleInc: ObservedIncarnation | null,
  authInc: ObservedIncarnation | null,
  tracker: DaemonDeathTracker
): DaemonPidOwner | null {
  const candidates = [
    handleInc,
    tracker.lastObservedLive,
    tracker.lastUnprovenGuard,
    authInc,
    ...tracker.pendingRestartStops.map((item) => item.target),
    ...tracker.pending,
    ...tracker.uncertainPredecessors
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
  tracker.lastUnprovenGuard = chosen
  return ownerFromIncarnation(chosen)
}
