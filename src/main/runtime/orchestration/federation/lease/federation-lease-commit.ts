import type {
  FederationAwayReason,
  FederationLeaseEvent,
  FederationLeaseEvidence
} from '../../../../../shared/orchestration/federation/federation-lease-contract'
import type { OrchestrationDb } from '../../db/orchestration-db'
import { getJoinedWorker } from '../../worker-join/joined-worker-store'
import {
  ensureDispatchLease,
  readDispatchLease,
  readServerLease,
  writeDispatchLease,
  writeServerLease
} from '../../db/federation/federation-lease-store'
import {
  listActiveLeasedDispatches,
  readLeasedDispatchFacts
} from '../../db/federation/leased-dispatch-facts'
import {
  presentDispatchLease,
  stepDispatchLease,
  stepServerLease,
  type FederationProbeOutcome
} from './federation-lease-transitions'

// Renewals of an unchanged live dispatch are written at most this often; list() may show lastSeenAt this stale.
const RENEWAL_WRITE_INTERVAL_MS = 60_000

export type ServerProbeCommit = {
  environmentId: string
  environmentName: string | null
  outcome: FederationProbeOutcome
  evidence: FederationLeaseEvidence | null
  now: number
  watchedSince: number
  suspectAfterMs: number
  away?: FederationAwayReason | null
  laptopGraceMs?: number
  awayMaxMs?: number
  /** The server is watched for its own sake (a probe chose it), so its lease is kept even with no dispatch. */
  keepLease?: boolean
  /** The work known when the probe started; work started during it waits for the next probe. */
  probedDispatchIds?: ReadonlySet<string>
}

/** Writes one probe's result and returns the events to publish after it. Synchronous, and it reads the
 *  server's active work now, not when the probe started: work that settled or was reset meanwhile is
 *  neither written nor reported. */
export function commitServerProbe(
  db: OrchestrationDb,
  commit: ServerProbeCommit
): FederationLeaseEvent[] {
  const work = listActiveLeasedDispatches(db).filter(
    (facts) =>
      facts.environmentId === commit.environmentId &&
      (commit.probedDispatchIds?.has(facts.dispatchId) ?? true)
  )
  const prev = readServerLease(db, commit.environmentId)
  // A probe of a host with no work keeps nothing; an owner's decision (left, lost) is kept for an idle host too.
  const decision = commit.outcome.kind === 'left' || commit.outcome.kind === 'lost'
  if (!prev && work.length === 0 && !decision && !commit.keepLease) {
    return []
  }
  const step = stepServerLease(prev, { ...commit, environmentName: commit.environmentName })
  const answeredBy = commit.outcome.kind === 'answered' ? commit.outcome.peerFingerprint : null
  const peerMatches = (fingerprint: string | null) =>
    answeredBy === null || fingerprint === null || fingerprint === answeredBy
  if (answeredBy !== null && work.some((facts) => !peerMatches(facts.peerFingerprint))) {
    step.lease = { ...step.lease, condition: 'peer_changed' }
  }
  const joinedWorker =
    work.length > 0 && commit.outcome.kind === 'answered' && commit.outcome.hostIncarnation !== null
      ? getJoinedWorker(db, commit.environmentId)
      : null
  const poolPod = joinedWorker?.state === 'joined' && joinedWorker.pool !== null
  writeServerLease(db, step.lease)
  const at = new Date(commit.now).toISOString()
  const dispatchEvents: FederationLeaseEvent[] = []
  for (const facts of work) {
    ensureDispatchLease(db, facts, at)
    const stored = readDispatchLease(db, facts.dispatchId)
    if (!stored) {
      continue
    }
    const next = stepDispatchLease(
      stored,
      step,
      commit.now,
      peerMatches(facts.peerFingerprint),
      facts.createdAt,
      poolPod
    )
    const renewalDue =
      commit.now - (Date.parse(stored.lastSeenAt ?? '') || 0) >= RENEWAL_WRITE_INTERVAL_MS ||
      stored.hostIncarnation !== next.lease.hostIncarnation
    if (next.changed || renewalDue) {
      writeDispatchLease(db, next.lease)
    }
    if (next.event) {
      dispatchEvents.push({
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: every dispatch event kind carries exactly a dispatch lease.
        kind: next.event as 'dispatch_lost',
        lease: presentDispatchLease(next.lease, facts)
      })
    }
  }
  const serverEvents = step.events.map((event) =>
    event.kind === 'server_lost'
      ? { ...event, dispatchIds: work.map((facts) => facts.dispatchId) }
      : event.kind === 'server_away' || event.kind === 'server_suspect'
        ? {
            ...event,
            dispatchIds: work
              .filter((facts) => readDispatchLease(db, facts.dispatchId)?.resolution == null)
              .map((facts) => facts.dispatchId)
          }
        : event
  )
  return [...serverEvents, ...dispatchEvents]
}

/** A move that completes after its old host already answered again: that host's copy runs now. */
export function returnedOldCopyEvent(
  db: OrchestrationDb,
  dispatchId: string,
  now: number
): FederationLeaseEvent | null {
  const stored = readDispatchLease(db, dispatchId)
  const server = stored ? readServerLease(db, stored.environmentId) : null
  if (
    !stored ||
    server?.state !== 'live' ||
    (stored.state === 'lost' && stored.reason !== 'pool_pod_recreated')
  ) {
    return null
  }
  const lease = { ...stored, changedAt: new Date(now).toISOString() }
  writeDispatchLease(db, lease)
  return {
    kind: 'dispatch_zombie_seen',
    lease: presentDispatchLease(lease, readLeasedDispatchFacts(db, dispatchId))
  }
}
