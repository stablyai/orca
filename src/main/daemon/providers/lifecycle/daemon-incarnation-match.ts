import type { DaemonReplaceReason } from '../../../../shared/telemetry/daemon-lifecycle-telemetry'
import {
  sameEndpointIdentity,
  type DaemonPidOwner
} from '../../endpoint/identity/daemon-endpoint-incarnation'
import {
  DaemonEndpointOwnershipError,
  DaemonOperationCanceledError
} from '../../launch/daemon-endpoint-adoption'
import type { DaemonProcessHandle } from '../../launch/daemon-spawner'
import type { DaemonEndpointIdentity } from '../../protocol/daemon-hello-protocol'

export type PendingReplacementTelemetry = {
  reason: DaemonReplaceReason
  liveSessionCount: number | null
  incumbent: ObservedIncarnation | null
}

export type PendingRestartStop = {
  target: ObservedIncarnation
  acknowledged: boolean
}

export type DaemonDeathTracker = {
  /** Un-emitted dead incarnations preserved individually across throttles, quits, and adapter swaps. */
  pending: ObservedIncarnation[]
  /** Deferred inferred replacement events waiting on reversible quit/validation fences. */
  pendingReplacements: PendingReplacementTelemetry[]
  /** Predecessors superseded before a failed launch: only reported if an abnormal exit later arrives. */
  uncertainPredecessors: ObservedIncarnation[]
  /** Exact restart targets whose shutdown was dispatched (and optionally acknowledged) awaiting exit classification. */
  pendingRestartStops: PendingRestartStop[]
  /** Incarnation keys already reported dead or superseded; touched on access so pinned auth never evicts. */
  retiredKeys: Set<string>
  /** Incarnation keys proven stopped/retired (never set by unproven died_respawn telemetry). */
  provenStoppedKeys: Set<string>
  /** Most recent known-live incarnation preserved if an intentional replacement fails before stopping it. */
  lastObservedLive: ObservedIncarnation | null
  /** Identities authenticated via direct reconnect during an in-flight serialized recovery. */
  observedDuringRecovery: ObservedIncarnation[] | null
  /** Per-spawner serialization tail from handle snapshot through lease transfer and tracker update. */
  tail: Promise<void>
  /** True while a serialized recovery operation is actively running on this spawner. */
  recoveryInFlight: boolean
  /** Incremented whenever a serialized recovery completes with a live handle. */
  completedRecoverySeq: number
  /** Guard so reversible quit/uninstall vetoes schedule at most one pending flush continuation. */
  vetoFlushScheduled: boolean
}

export type ObservedIncarnation = {
  key: string | null
  nonce: string | null
  pid: number | null
  startedAtMs: number | null
  identity: DaemonEndpointIdentity | null
  adopted: boolean
  eligibleForFlush?: boolean
  eligibleOnAbnormalExit?: boolean
  supersededKeys?: string[]
}

export function incarnationFromOwner(owner: DaemonPidOwner): ObservedIncarnation {
  const nonce = owner.launchNonce || null
  return {
    key: nonce
      ? `nonce:${nonce}`
      : owner.startedAtMs !== null
        ? `pid:${owner.pid}:${owner.startedAtMs}`
        : null,
    nonce,
    pid: owner.pid,
    startedAtMs: owner.startedAtMs,
    identity:
      owner.startedAtMs !== null && owner.launchNonce
        ? { pid: owner.pid, startedAtMs: owner.startedAtMs, launchNonce: owner.launchNonce }
        : null,
    adopted: false
  }
}

export function incarnationFromIdentity(
  identity: DaemonEndpointIdentity | null
): ObservedIncarnation | null {
  return identity ? incarnationFromOwner(identity) : null
}

export function incarnationFromHandle(
  handle: DaemonProcessHandle | null
): ObservedIncarnation | null {
  if (!handle) {
    return null
  }
  const adopted = handle.adopted === true
  if (handle.observedIdentity) {
    const id = handle.observedIdentity
    const nonce = id.launchNonce || handle.launchNonce || null
    return {
      key: nonce ? `nonce:${nonce}` : `pid:${id.pid}:${id.startedAtMs}`,
      nonce,
      pid: id.pid,
      startedAtMs: id.startedAtMs,
      identity: id,
      adopted
    }
  }
  const nonce = handle.launchNonce || null
  return {
    key: nonce ? `nonce:${nonce}` : null,
    nonce,
    pid: null,
    startedAtMs: null,
    identity: null,
    adopted
  }
}

export function ownerFromIncarnation(inc: ObservedIncarnation | null): DaemonPidOwner | null {
  if (!inc || inc.pid === null) {
    return null
  }
  return {
    pid: inc.pid,
    startedAtMs: inc.startedAtMs,
    launchNonce: inc.nonce ?? null
  }
}

export function markKeyProvenStopped(tracker: DaemonDeathTracker, key: string | null): void {
  if (!key) {
    return
  }
  tracker.provenStoppedKeys.delete(key)
  tracker.provenStoppedKeys.add(key)
  while (tracker.provenStoppedKeys.size > 64) {
    const oldest = tracker.provenStoppedKeys.values().next().value
    if (oldest === undefined) {
      break
    }
    tracker.provenStoppedKeys.delete(oldest)
  }
}

/** Pick the newest known-live owner independently of telemetry retirement, skipping only proven-stopped incarnations. */
export function selectGuardOwner(
  handleInc: ObservedIncarnation | null,
  authInc: ObservedIncarnation | null,
  tracker: DaemonDeathTracker
): DaemonPidOwner | null {
  const candidates = [handleInc, tracker.lastObservedLive, authInc].filter(
    (item): item is ObservedIncarnation =>
      item !== null && item.pid !== null && (!item.key || !tracker.provenStoppedKeys.has(item.key))
  )
  if (candidates.length === 0) {
    return null
  }
  return ownerFromIncarnation(candidates.reduce((acc, next) => pickNewerCandidate(acc, next)))
}

export function sameObservedIncarnation(a: ObservedIncarnation, b: ObservedIncarnation): boolean {
  if (a.identity && b.identity) {
    return sameEndpointIdentity(a.identity, b.identity)
  }
  if (a.nonce && b.nonce) {
    return a.nonce === b.nonce
  }
  return a.key !== null && b.key !== null && a.key === b.key
}

export function pickNewerCandidate(
  left: ObservedIncarnation,
  right: ObservedIncarnation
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
  const preferRight =
    left.startedAtMs !== null && right.startedAtMs !== null
      ? right.startedAtMs >= left.startedAtMs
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

/** Distinguish real abort/cleanup/handover/restart cancellations from unrelated ordinary launch failures. */
export function isLaunchCancellationError(error: unknown, launchSignal: AbortSignal): boolean {
  if (error instanceof DaemonOperationCanceledError) {
    return true
  }
  if (error instanceof DaemonEndpointOwnershipError && error.canceled === true) {
    return true
  }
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

export function exitMatchForIncarnation(incarnation: ObservedIncarnation) {
  return {
    pid: incarnation.pid,
    launchNonce: incarnation.nonce,
    startedAtMs: incarnation.startedAtMs
  }
}

const MAX_RETIRED_INCARNATIONS = 64

export function markKeyRetired(tracker: DaemonDeathTracker, key: string | null): void {
  if (!key) {
    return
  }
  tracker.retiredKeys.delete(key)
  tracker.retiredKeys.add(key)
  while (tracker.retiredKeys.size > MAX_RETIRED_INCARNATIONS) {
    const oldest = tracker.retiredKeys.values().next().value
    if (oldest !== undefined) {
      tracker.retiredKeys.delete(oldest)
    }
  }
}

export function dropIncarnationFromQueues(
  tracker: DaemonDeathTracker,
  target: ObservedIncarnation,
  options?: { keepRestartStops?: boolean }
): void {
  tracker.pending = tracker.pending.filter((item) => !sameObservedIncarnation(item, target))
  tracker.uncertainPredecessors = tracker.uncertainPredecessors.filter(
    (item) => !sameObservedIncarnation(item, target)
  )
  tracker.pendingReplacements = tracker.pendingReplacements.filter(
    (item) => !item.incumbent || !sameObservedIncarnation(item.incumbent, target)
  )
  if (!options?.keepRestartStops) {
    tracker.pendingRestartStops = tracker.pendingRestartStops.filter(
      (item) => !sameObservedIncarnation(item.target, target)
    )
  }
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
  tracker.uncertainPredecessors.push({
    ...incarnation,
    eligibleForFlush: options?.eligibleForFlush === true
  })
  const limit = options?.maxItems ?? 16
  while (tracker.uncertainPredecessors.length > limit) {
    tracker.uncertainPredecessors.shift()
  }
}

export async function runSerializedQueue<T>(
  state: { tail: Promise<void> },
  operation: () => Promise<T>
): Promise<T> {
  const previous = state.tail
  const { promise: current, resolve: release } = Promise.withResolvers<void>()
  state.tail = previous.then(
    () => current,
    () => current
  )
  await previous.catch(() => {})
  try {
    return await operation()
  } finally {
    release()
  }
}
