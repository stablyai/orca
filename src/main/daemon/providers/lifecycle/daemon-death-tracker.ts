import type { DaemonPidOwner } from '../../endpoint/identity/daemon-endpoint-incarnation'
import * as exitRecord from '../../launch/daemon-exit-record'
import type { DaemonProcessHandle, DaemonSpawner } from '../../launch/daemon-spawner'
import { trackDaemonDeath } from '../../observability/daemon-runtime-health'
import { trackDaemonRetired } from '../../observability/daemon-lifecycle-event'
import type { DaemonEndpointIdentity } from '../../protocol/daemon-hello-protocol'
import * as match from './daemon-incarnation-match'
import * as order from './daemon-incarnation-order'
import type {
  DaemonDeathTracker,
  ObservedIncarnation,
  PendingReplacementTelemetry
} from './daemon-incarnation-match'
import { isDaemonRestartInFlight } from './daemon-restart-state'

export const markKeyRetired = order.markKeyRetired
export type { DaemonDeathTracker, PendingReplacementTelemetry }

const MAX_PENDING_DEATHS = 16

const spawnerDeathTrackers = new WeakMap<DaemonSpawner, DaemonDeathTracker>()

export function getDeathTracker(spawner: DaemonSpawner): DaemonDeathTracker {
  let tracker = spawnerDeathTrackers.get(spawner)
  if (!tracker) {
    tracker = match.createDeathTracker()
    spawnerDeathTrackers.set(spawner, tracker)
  }
  return tracker
}

/** Revive a proven-live survivor or newly launched incarnation so its future real death is never suppressed. */
export function reviveObservedIncarnation(
  tracker: DaemonDeathTracker,
  incarnation: ObservedIncarnation | null
): void {
  if (incarnation?.key) {
    tracker.retiredKeys.delete(incarnation.key)
    tracker.provenStoppedKeys.delete(incarnation.key)
  }
  if (incarnation) {
    order.noteObservedOrder(tracker, incarnation, true)
    tracker.lastObservedLive = incarnation
    order.retainUnprovenGuard(tracker, incarnation)
  }
}

/** Revive a directly reconnected daemon, drop any stale pending death for it, and retain any superseded live incarnation for abnormal exit evidence. */
export function observeDirectAuthenticatedLive(
  tracker: DaemonDeathTracker,
  identity: DaemonEndpointIdentity
): void {
  const live = match.incarnationFromIdentity(identity)
  if (!live) {
    return
  }
  const prevLive = tracker.lastObservedLive
  if (
    prevLive &&
    !match.sameObservedIncarnation(prevLive, live) &&
    (!prevLive.key || !tracker.retiredKeys.has(prevLive.key))
  ) {
    order.recordUncertainPredecessor(tracker, prevLive, { eligibleForFlush: false })
  }
  match.dropIncarnationFromQueues(tracker, live, { keepRestartStops: isDaemonRestartInFlight() })
  reviveObservedIncarnation(tracker, live)
  const observed = tracker.observedDuringRecovery
  if (observed && !observed.some((item) => match.sameObservedIncarnation(item, live))) {
    observed.push(live)
    if (observed.length > MAX_PENDING_DEATHS) {
      observed.shift()
    }
  }
}

const isPendingKey = (tracker: DaemonDeathTracker, key: string): boolean =>
  tracker.pending.some((item) => item.key === key)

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
  options?: {
    matchOnly?: boolean
    keepRestartStop?: boolean
    provenStopped?: boolean
    supersededCandidates?: readonly (ObservedIncarnation | null)[]
  }
): void {
  const retired = match.incarnationFromOwner(identity)
  order.noteObservedOrder(tracker, retired)
  markKeyRetired(tracker, retired.key)
  if (options?.provenStopped !== false) {
    order.markIncarnationProvenStopped(tracker, retired)
  } else {
    order.retainUnprovenGuard(tracker, retired)
  }
  for (const item of tracker.pending) {
    if (match.sameObservedIncarnation(item, retired)) {
      retireNonPendingKeys(tracker, item.supersededKeys)
    }
  }
  match.dropIncarnationFromQueues(tracker, retired, { keepRestartStops: options?.keepRestartStop })
  if (options?.matchOnly) {
    if (
      tracker.lastObservedLive &&
      match.sameObservedIncarnation(tracker.lastObservedLive, retired)
    ) {
      tracker.lastObservedLive = null
    }
    return
  }
  for (const candidate of [tracker.lastObservedLive, ...(options?.supersededCandidates ?? [])]) {
    if (!candidate) {
      continue
    }
    const isSame = match.sameObservedIncarnation(candidate, retired)
    if (
      !isSame &&
      (!order.isNotNewerIncarnation(candidate, retired, tracker.observedOrderByKey) ||
        exitRecord.getDaemonExitClassification(match.exitMatchForIncarnation(candidate)) ===
          'abnormal')
    ) {
      continue
    }
    if (candidate.key && !isPendingKey(tracker, candidate.key)) {
      markKeyRetired(tracker, candidate.key)
    }
    retireNonPendingKeys(tracker, candidate.supersededKeys)
    if (
      tracker.lastObservedLive &&
      match.sameObservedIncarnation(tracker.lastObservedLive, candidate)
    ) {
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
    if (
      !candidate ||
      tracker.pending.some((item) => match.sameObservedIncarnation(item, candidate))
    ) {
      continue
    }
    markKeyRetired(tracker, candidate.key)
    retireNonPendingKeys(tracker, candidate.supersededKeys)
    if (
      tracker.lastObservedLive &&
      match.sameObservedIncarnation(tracker.lastObservedLive, candidate)
    ) {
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
  const chosen = candidates.reduce((acc, next) =>
    order.pickNewerCandidate(acc, next, tracker.observedOrderByKey)
  )
  if (
    !liveHandle &&
    !liveObserved &&
    tracker.pending.some((item) =>
      order.isStrictlyOlderIncarnation(chosen, item, tracker.observedOrderByKey)
    )
  ) {
    return null
  }
  order.noteObservedOrder(tracker, chosen)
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
  order.noteObservedOrder(tracker, incarnation)
  // Preserve prior eligibility conditionally on abnormal exit before enforcing one disposition.
  const priorUncertain = tracker.uncertainPredecessors.find((item) =>
    match.sameObservedIncarnation(item, incarnation)
  )
  const inheritAbnormalEligibility =
    priorUncertain?.eligibleForFlush === true || incarnation.eligibleOnAbnormalExit === true
  tracker.uncertainPredecessors = tracker.uncertainPredecessors.filter(
    (item) => !match.sameObservedIncarnation(item, incarnation)
  )
  tracker.pendingReplacements = tracker.pendingReplacements.filter(
    (item) => !item.incumbent || !match.sameObservedIncarnation(item.incumbent, incarnation)
  )
  if (
    tracker.lastObservedLive &&
    match.sameObservedIncarnation(tracker.lastObservedLive, incarnation)
  ) {
    tracker.lastObservedLive = null
  }
  const existing = tracker.pending.find((item) => match.sameObservedIncarnation(item, incarnation))
  if (existing) {
    existing.pid ??= incarnation.pid
    existing.eligibleForFlush = existing.eligibleForFlush || options?.eligibleForFlush === true
    if (inheritAbnormalEligibility) {
      existing.eligibleOnAbnormalExit = true
    }
    if (incarnation.supersededKeys?.length) {
      existing.supersededKeys = [
        ...new Set([...(existing.supersededKeys ?? []), ...incarnation.supersededKeys])
      ]
    }
    return
  }
  tracker.pending.push({
    ...incarnation,
    eligibleForFlush: options?.eligibleForFlush === true,
    ...(inheritAbnormalEligibility ? { eligibleOnAbnormalExit: true } : {})
  })
  while (tracker.pending.length > MAX_PENDING_DEATHS) {
    const dropped = tracker.pending.shift()
    if (dropped) {
      markKeyRetired(tracker, dropped.key)
    }
  }
}

export function dropReadoptedSurvivor(
  tracker: DaemonDeathTracker,
  nextHandle: DaemonProcessHandle | null,
  nextInc: ObservedIncarnation | null
): void {
  if (nextHandle?.adopted === true && nextInc) {
    match.dropIncarnationFromQueues(tracker, nextInc)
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
    const exitMatch = match.exitMatchForIncarnation(pending)
    // Preserve exact watched-exit proof before log consumption so PID reuse never wedges missing-endpoint retries.
    const exit = exitRecord.peekDaemonExitRecord(exitMatch)
    if (exit !== null) {
      order.markIncarnationProvenStopped(tracker, pending)
    }
    try {
      console.warn(exitRecord.daemonDiedRespawnMessage(undefined, exitMatch))
    } catch {
      // Diagnostics must never reject a completed recovery or drop its adoption lease.
    }
    try {
      trackDaemonRetired('died_respawn')
      trackDaemonDeath(pending, exit)
    } catch {
      // Telemetry must never reject a completed recovery or drop its adoption lease.
    }
  }
}
