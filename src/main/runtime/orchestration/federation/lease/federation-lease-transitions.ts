import type {
  FederationDispatchLease,
  FederationLeaseEvent
} from '../../../../../shared/orchestration/federation/federation-lease-contract'
import type { StoredDispatchLease } from '../../db/federation/federation-lease-store'
import type { ServerStep } from './federation-server-lease-step'
import { exposeUtcTimestamp } from '../../db/utc-timestamp'

export {
  stepServerLease,
  type FederationProbeOutcome,
  type ServerStep,
  type ServerStepInput
} from './federation-server-lease-step'

const iso = (ms: number): string => new Date(ms).toISOString()

/** SQLite's datetime('now') drops the fraction, so a record made in `at`'s own second counts as after it. */
export function dispatchStartedAfter(
  createdAt: string | null | undefined,
  leaseChangedAt: string | null,
  at: string | null
): boolean {
  const created = Date.parse(exposeUtcTimestamp(createdAt ?? null) ?? '')
  const started = Number.isFinite(created) ? created + 999 : Date.parse(leaseChangedAt ?? '') || 0
  return started > (Date.parse(at ?? '') || 0)
}

/** How often a replaced dispatch that still answers is reported again. */
export const ZOMBIE_REPEAT_MS = 60_000

export type DispatchStep = {
  lease: StoredDispatchLease
  /** The event to raise, already filtered by the lease's resolution. */
  event: FederationLeaseEvent['kind'] | null
  changed: boolean
}

/** Moves one dispatch's lease after its server's step. A resolved lease never raises lost or restarted
 *  again; one resolved as replaced that answers again is a zombie the consumer must stop. */
export function stepDispatchLease(
  prev: StoredDispatchLease,
  server: ServerStep,
  now: number,
  /** False when the server answering is not the one the dispatch was started on: no renewal. */
  peerMatches = true,
  /** When the dispatch was made; its lease row may be written after the loss, so changedAt is not it. */
  dispatchCreatedAt?: string | null,
  poolPod = false
): DispatchStep {
  const resolution = prev.resolution?.kind ?? null
  const settledByConsumer = resolution !== null && resolution !== 'resumed'
  const at = iso(now)
  const move = (
    patch: Partial<StoredDispatchLease>,
    event: FederationLeaseEvent['kind'] | null
  ): DispatchStep => ({
    lease: { ...prev, ...patch, changedAt: at },
    event: settledByConsumer && event !== 'dispatch_zombie_seen' ? null : event,
    changed: true
  })
  const { lease: serverLease } = server
  // Down on purpose: its work is neither renewed nor doubted until it answers again.
  if (serverLease.state === 'away' || serverLease.state === 'left') {
    return { lease: prev, event: null, changed: false }
  }
  // Only work that existed when the loss was decided inherits it; work started since is merely unconfirmed.
  const startedAfterLoss =
    serverLease.state === 'lost' &&
    dispatchStartedAfter(dispatchCreatedAt, prev.changedAt, serverLease.lostAt)
  if (startedAfterLoss) {
    return prev.state === 'live'
      ? move({ state: 'suspect', reason: 'server_silent' }, null)
      : { lease: prev, event: null, changed: false }
  }
  if (serverLease.state === 'lost') {
    return prev.state === 'lost'
      ? { lease: prev, event: null, changed: false }
      : move(
          { state: 'lost', reason: serverLease.lostReason, evidence: serverLease.evidence },
          'dispatch_lost'
        )
  }
  if (serverLease.state === 'suspect') {
    return prev.state === 'live'
      ? move({ state: 'suspect', reason: 'server_silent' }, null)
      : { lease: prev, event: null, changed: false }
  }
  if (!peerMatches) {
    return prev.state === 'live'
      ? move({ state: 'suspect', reason: 'peer_changed' }, null)
      : { lease: prev, event: null, changed: false }
  }
  const seen: Partial<StoredDispatchLease> = {
    runtimeId: serverLease.runtimeId,
    hostIncarnation: serverLease.hostIncarnation,
    lastSeenAt: at
  }
  const ranUnderOlderHost =
    prev.hostIncarnation !== null &&
    serverLease.hostIncarnation !== null &&
    prev.hostIncarnation !== serverLease.hostIncarnation
  // A host back from away or loss whose work was replaced meanwhile runs a copy that must not resume.
  if ((prev.state === 'lost' || server.afterAway) && resolution === 'replaced') {
    // Once: it answers as live from now on, and its resolution keeps it from raising lost again.
    return move({ ...seen, state: 'live', reason: null }, 'dispatch_zombie_seen')
  }
  // Until its host reports the old copy settled, it is reported again, so a missed or failed stop is retried.
  if (resolution === 'replaced' && now - (Date.parse(prev.changedAt) || 0) >= ZOMBIE_REPEAT_MS) {
    return move(seen, 'dispatch_zombie_seen')
  }
  const heldForWake = serverLease.wakeHolds.some((hold) => hold.dispatchId === prev.dispatchId)
  if (prev.state === 'lost' && prev.reason === 'pool_pod_recreated' && !heldForWake) {
    return { lease: prev, event: null, changed: false }
  }
  if (poolPod && prev.kind === 'remote_owned' && ranUnderOlderHost && !heldForWake) {
    return move(
      { ...seen, state: 'lost', reason: 'pool_pod_recreated', evidence: null },
      prev.state === 'lost' ? null : 'dispatch_lost'
    )
  }
  if (ranUnderOlderHost && prev.state !== 'restarted') {
    return move(
      {
        ...seen,
        state: 'restarted',
        reason: server.afterAway ? 'server_resumed' : 'server_restarted',
        evidence: null
      },
      'dispatch_restarted'
    )
  }
  if (prev.state === 'lost') {
    return move({ ...seen, state: 'live', reason: null, evidence: null }, 'dispatch_recovered')
  }
  if (prev.state === 'suspect') {
    return move({ ...seen, state: 'live', reason: null }, null)
  }
  // restarted stays restarted until the consumer resumes it; live just renews.
  return { lease: { ...prev, ...seen }, event: null, changed: false }
}

/** The public shape: the stored lease plus the dispatch's own ids. */
export function presentDispatchLease(
  stored: StoredDispatchLease,
  facts: {
    runId: string | null
    taskId: string | null
    environmentName: string | null
    conversationId: string | null
    worktreeId: string | null
    agent: string | null
  } | null
): FederationDispatchLease {
  return {
    ...stored,
    runId: facts?.runId ?? null,
    taskId: facts?.taskId ?? null,
    environmentName: facts?.environmentName ?? null,
    conversationId: facts?.conversationId ?? null,
    worktreeId: facts?.worktreeId ?? null,
    agent: facts?.agent ?? null
  }
}
