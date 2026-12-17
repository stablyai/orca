import type { DaemonReplaceReason } from '../../../../shared/telemetry/daemon-lifecycle-telemetry'
import type { DaemonPidOwner } from '../../endpoint/identity/daemon-endpoint-incarnation'
import {
  daemonDiedRespawnMessage,
  getDaemonExitClassification
} from '../../launch/daemon-exit-record'
import type { DaemonProcessHandle, DaemonSpawner } from '../../launch/daemon-spawner'
import { trackDaemonRetired } from '../../observability/daemon-lifecycle-event'
import type { DaemonEndpointIdentity } from '../../protocol/daemon-hello-protocol'
import {
  incarnationFromIdentity,
  incarnationFromOwner,
  pickNewerCandidate,
  sameObservedIncarnation,
  type ObservedIncarnation
} from './daemon-incarnation-match'

const MAX_RETIRED_INCARNATIONS = 64
const MAX_PENDING_DEATHS = 16

export type PendingReplacementTelemetry = {
  reason: DaemonReplaceReason
  liveSessionCount: number | null
  incumbent: ObservedIncarnation | null
}

export type DaemonDeathTracker = {
  /** Un-emitted dead incarnations preserved individually across throttles, quits, and adapter swaps. */
  pending: ObservedIncarnation[]
  /** Deferred inferred replacement events waiting on reversible quit/validation fences. */
  pendingReplacements: PendingReplacementTelemetry[]
  /** Predecessors superseded before a failed launch: only reported if an abnormal exit later arrives. */
  uncertainPredecessors: ObservedIncarnation[]
  /** Incarnation keys already reported dead or superseded; touched on access so pinned auth never evicts. */
  retiredKeys: Set<string>
  /** Most recent known-live incarnation preserved if an intentional replacement fails before stopping it. */
  lastObservedLive: ObservedIncarnation | null
  /** Per-spawner serialization tail from handle snapshot through lease transfer and tracker update. */
  tail: Promise<void>
  /** Incremented whenever a serialized recovery completes with a live handle. */
  completedRecoverySeq: number
  /** Guard so reversible quit/uninstall vetoes schedule at most one pending flush continuation. */
  vetoFlushScheduled: boolean
}

const spawnerDeathTrackers = new WeakMap<DaemonSpawner, DaemonDeathTracker>()

export function getDeathTracker(spawner: DaemonSpawner): DaemonDeathTracker {
  let tracker = spawnerDeathTrackers.get(spawner)
  if (!tracker) {
    tracker = {
      pending: [],
      pendingReplacements: [],
      uncertainPredecessors: [],
      retiredKeys: new Set<string>(),
      lastObservedLive: null,
      tail: Promise.resolve(),
      completedRecoverySeq: 0,
      vetoFlushScheduled: false
    }
    spawnerDeathTrackers.set(spawner, tracker)
  }
  return tracker
}

export function markKeyRetired(tracker: DaemonDeathTracker, key: string | null): void {
  if (!key) {
    return
  }
  tracker.retiredKeys.delete(key)
  tracker.retiredKeys.add(key)
  while (tracker.retiredKeys.size > MAX_RETIRED_INCARNATIONS) {
    const oldest = tracker.retiredKeys.values().next().value
    if (oldest === undefined) {
      break
    }
    tracker.retiredKeys.delete(oldest)
  }
}

function dropIncarnationFromQueues(tracker: DaemonDeathTracker, target: ObservedIncarnation): void {
  tracker.pending = tracker.pending.filter((item) => !sameObservedIncarnation(item, target))
  tracker.uncertainPredecessors = tracker.uncertainPredecessors.filter(
    (item) => !sameObservedIncarnation(item, target)
  )
  tracker.pendingReplacements = tracker.pendingReplacements.filter(
    (item) => !item.incumbent || !sameObservedIncarnation(item.incumbent, target)
  )
}

/** Revive a proven-live survivor or newly launched incarnation so its future real death is never suppressed. */
export function reviveObservedIncarnation(
  tracker: DaemonDeathTracker,
  incarnation: ObservedIncarnation | null
): void {
  if (incarnation?.key) {
    tracker.retiredKeys.delete(incarnation.key)
  }
  if (incarnation) {
    tracker.lastObservedLive = incarnation
  }
}

/** Revive a directly reconnected daemon and drop any stale pending death for it. */
export function observeDirectAuthenticatedLive(
  tracker: DaemonDeathTracker,
  identity: DaemonEndpointIdentity
): void {
  const live = incarnationFromIdentity(identity)
  if (!live) {
    return
  }
  dropIncarnationFromQueues(tracker, live)
  reviveObservedIncarnation(tracker, live)
}

function isPendingKey(tracker: DaemonDeathTracker, key: string): boolean {
  return tracker.pending.some((item) => item.key === key)
}

function retireNonPendingKeys(tracker: DaemonDeathTracker, keys?: readonly string[]): void {
  for (const key of keys ?? []) {
    if (!isPendingKey(tracker, key)) {
      markKeyRetired(tracker, key)
    }
  }
}

export function retireProvenIncarnation(
  tracker: DaemonDeathTracker,
  identity: DaemonPidOwner,
  options?: { matchOnly?: boolean; supersededCandidates?: readonly (ObservedIncarnation | null)[] }
): void {
  const retired = incarnationFromOwner(identity)
  markKeyRetired(tracker, retired.key)
  const remaining: ObservedIncarnation[] = []
  for (const item of tracker.pending) {
    if (sameObservedIncarnation(item, retired)) {
      retireNonPendingKeys(tracker, item.supersededKeys)
      continue
    }
    remaining.push(item)
  }
  tracker.pending = remaining
  tracker.uncertainPredecessors = tracker.uncertainPredecessors.filter(
    (item) => !sameObservedIncarnation(item, retired)
  )
  tracker.pendingReplacements = tracker.pendingReplacements.filter(
    (item) => !item.incumbent || !sameObservedIncarnation(item.incumbent, retired)
  )
  if (options?.matchOnly) {
    if (tracker.lastObservedLive && sameObservedIncarnation(tracker.lastObservedLive, retired)) {
      tracker.lastObservedLive = null
    }
    return
  }
  for (const candidate of [tracker.lastObservedLive, ...(options?.supersededCandidates ?? [])]) {
    if (!candidate) {
      continue
    }
    const isSame = sameObservedIncarnation(candidate, retired)
    const isOlder =
      !isSame &&
      (candidate.startedAtMs === null ||
        retired.startedAtMs === null ||
        candidate.startedAtMs <= retired.startedAtMs)
    if (
      (!isSame && !isOlder) ||
      (!isSame &&
        getDaemonExitClassification({
          pid: candidate.pid,
          launchNonce: candidate.nonce,
          startedAtMs: candidate.startedAtMs
        }) === 'abnormal')
    ) {
      continue
    }
    if (candidate.key && !isPendingKey(tracker, candidate.key)) {
      markKeyRetired(tracker, candidate.key)
    }
    retireNonPendingKeys(tracker, candidate.supersededKeys)
    if (tracker.lastObservedLive && sameObservedIncarnation(tracker.lastObservedLive, candidate)) {
      tracker.lastObservedLive = null
    }
  }
}

/** Retire non-pending incumbents after an attributed self-retirement without erasing queued real deaths. */
export function retireAttributedIncumbents(
  tracker: DaemonDeathTracker,
  candidates: readonly (ObservedIncarnation | null)[]
): void {
  for (const candidate of candidates) {
    if (!candidate || tracker.pending.some((item) => sameObservedIncarnation(item, candidate))) {
      continue
    }
    markKeyRetired(tracker, candidate.key)
    retireNonPendingKeys(tracker, candidate.supersededKeys)
    if (tracker.lastObservedLive && sameObservedIncarnation(tracker.lastObservedLive, candidate)) {
      tracker.lastObservedLive = null
    }
  }
}

function isRetiredOrPinnedStale(
  tracker: DaemonDeathTracker,
  candidate: ObservedIncarnation | null
): boolean {
  if (!candidate?.key) {
    return false
  }
  if (tracker.retiredKeys.has(candidate.key)) {
    markKeyRetired(tracker, candidate.key)
    return true
  }
  return tracker.pending.some((item) => item.supersededKeys?.includes(candidate.key!) === true)
}

export function selectActiveIncarnation(
  handleInc: ObservedIncarnation | null,
  authInc: ObservedIncarnation | null,
  tracker: DaemonDeathTracker
): ObservedIncarnation | null {
  const liveHandle = handleInc && !isRetiredOrPinnedStale(tracker, handleInc) ? handleInc : null
  const liveObserved =
    tracker.lastObservedLive && !isRetiredOrPinnedStale(tracker, tracker.lastObservedLive)
      ? tracker.lastObservedLive
      : null
  const liveAuth = authInc && !isRetiredOrPinnedStale(tracker, authInc) ? authInc : null
  const candidates = [liveHandle, liveObserved, liveAuth].filter(
    (item): item is ObservedIncarnation => item !== null
  )
  if (candidates.length === 0) {
    return null
  }
  const chosen = candidates.reduce((acc, next) => pickNewerCandidate(acc, next))
  if (
    !liveHandle &&
    !liveObserved &&
    chosen.startedAtMs !== null &&
    tracker.pending.some(
      (item) => item.startedAtMs !== null && chosen.startedAtMs! < item.startedAtMs
    )
  ) {
    return null
  }
  return chosen
}

export function recordPendingDeath(
  tracker: DaemonDeathTracker,
  incarnation: ObservedIncarnation | null,
  options?: { eligibleForFlush?: boolean }
): void {
  if (!incarnation) {
    return
  }
  if (tracker.lastObservedLive && sameObservedIncarnation(tracker.lastObservedLive, incarnation)) {
    tracker.lastObservedLive = null
  }
  const existing = tracker.pending.find((item) => sameObservedIncarnation(item, incarnation))
  if (existing) {
    existing.pid ??= incarnation.pid
    existing.eligibleForFlush = existing.eligibleForFlush || options?.eligibleForFlush === true
    if (incarnation.supersededKeys?.length) {
      existing.supersededKeys = [
        ...new Set([...(existing.supersededKeys ?? []), ...incarnation.supersededKeys])
      ]
    }
    return
  }
  tracker.pending.push({ ...incarnation, eligibleForFlush: options?.eligibleForFlush === true })
  while (tracker.pending.length > MAX_PENDING_DEATHS) {
    const dropped = tracker.pending.shift()
    if (dropped) {
      markKeyRetired(tracker, dropped.key)
    }
  }
}

export function markPendingEligibleForFlush(tracker: DaemonDeathTracker): void {
  for (const item of tracker.pending) {
    item.eligibleForFlush = true
  }
}

export function dropReadoptedSurvivor(
  tracker: DaemonDeathTracker,
  nextHandle: DaemonProcessHandle | null,
  nextInc: ObservedIncarnation | null
): void {
  if (nextHandle?.adopted === true && nextInc) {
    dropIncarnationFromQueues(tracker, nextInc)
  }
}

export function emitPendingDeaths(
  tracker: DaemonDeathTracker,
  options?: { eligibleOnly?: boolean }
): void {
  const toEmit = options?.eligibleOnly
    ? tracker.pending.filter((item) => item.eligibleForFlush === true)
    : tracker.pending
  if (toEmit.length === 0) {
    return
  }
  tracker.pending = options?.eligibleOnly
    ? tracker.pending.filter((item) => item.eligibleForFlush !== true)
    : []
  for (const pending of toEmit) {
    markKeyRetired(tracker, pending.key)
    for (const key of pending.supersededKeys ?? []) {
      markKeyRetired(tracker, key)
    }
    try {
      console.warn(
        daemonDiedRespawnMessage(undefined, {
          pid: pending.pid,
          launchNonce: pending.nonce,
          startedAtMs: pending.startedAtMs
        })
      )
    } catch {
      // Diagnostics must never reject a completed recovery or drop its adoption lease.
    }
    try {
      trackDaemonRetired('died_respawn')
    } catch {
      // Telemetry must never reject a completed recovery or drop its adoption lease.
    }
  }
}
