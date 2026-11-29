// The bounded read behind a connector conversation's working state: only its workers that may still
// run, read off the runtime's thread, then projected with the runtime's liveness evidence.
import {
  sessionWorkerIsRunning,
  sessionWorkerIsWorking,
  type OrchestrationSessionWorker
} from '../../../../../../shared/orchestration-session-workers'
import { prefetchedSessionParties } from '../../../../orchestration/addressing/session-party-reader'
import type { ConnectorWorkerCandidate } from '../../../../orchestration/db/connector-workers/connector-worker-candidates'
import {
  ORCHESTRATION_FLEET_PAGE_MAX,
  type FleetDurableWorker
} from '../../../../../../shared/orchestration/fleet/orchestration-fleet-projection'
import { fleetWorkerIdentity } from '../../../../../../shared/orchestration/fleet/orchestration-fleet-agent-status-evidence'
import { orchestrationReader } from '../../../../orchestration/db/reader-worker/orchestration-reader-client'
import type { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import { projectWorkerAttentionInput } from '../../../../orchestration/db/worker-terminal/worker-terminal-attention-query'
import { chatAssigneeSessionId } from '../../../../orchestration/workers/lifecycle/chat-assignee'
import { resolveStructuredWorkerIdentity } from '../../../../orchestration/terminal-authority/structured-sessions/structured-worker-authority'
import { resolveStructuredWorkerForDispatch } from '../structured-workers/orchestration-structured-worker-lifecycle'
import {
  hasPendingQuestion,
  projectDispatchFleet,
  readDispatchFleetEvidence,
  sessionWorkerActivity,
  withStructuredLiveness,
  type SessionWorkersRuntime
} from './session-workers-method'
import { sessionWorkerState } from './session-worker-state'

/** What a connector conversation's activity needs of each worker that may still run. */
export type SessionWorkerActivityFacts = Pick<
  OrchestrationSessionWorker,
  'state' | 'activity' | 'pendingQuestion'
> & {
  /** Workers it started are still open: an idle lead waiting on them still has work running. */
  helpersRunning: boolean
  /** A running local chat worker's session, read only where every running worker of its chat is
   *  idle with nothing under it (the only state a usage limit is named in); null otherwise, and for
   *  a terminal or remote worker. */
  chatSessionId: string | null
}

/** A worker's facts and what its chat identity, if one is needed, is read from. */
export type ConnectorWorkerRead = {
  facts: SessionWorkerActivityFacts
  local: boolean
  dispatchId: string
  durable: FleetDurableWorker
}

/**
 * The connector-started workers of each of these chats that may still run, by chat: their database
 * reads all run on the orchestration reader thread in one pass, and only those workers are projected
 * here, with the runtime's liveness evidence.
 */
export async function readConnectorWorkerActivity(
  runtime: SessionWorkersRuntime,
  sessionIds: readonly string[]
): Promise<Map<string, SessionWorkerActivityFacts[]>> {
  const bySession = new Map<string, SessionWorkerActivityFacts[]>(
    sessionIds.map((sessionId) => [sessionId, []])
  )
  const db = runtime.getOrchestrationDb()
  const { candidates, federated, chatParties } = await orchestrationReader().read(
    db,
    'connectorWorkerCandidates',
    {
      sessionIds,
      now: Date.now()
    }
  )
  if (candidates.length === 0) {
    return bySession
  }
  const now = Date.now()
  const evidence = readDispatchFleetEvidence(runtime)
  const parties = prefetchedSessionParties(db, chatParties)
  const sessionOf = new Map(
    candidates.map((candidate) => [candidate.row.dispatchId, candidate.sessionId])
  )
  const helpersOf = new Set(
    candidates.flatMap((candidate) => (candidate.openChildren ? [candidate.row.dispatchId] : []))
  )
  // Projected in as few passes as keep each conversation's status owners its own (see packConversations),
  // one after another: a later pass then finds a paired host that missed its deadline marked overdue
  // instead of queueing behind its unanswered read.
  const projections: Awaited<ReturnType<typeof projectDispatchFleet>>[] = []
  for (const group of packConversations(candidates)) {
    const ids = new Set(group.map((candidate) => candidate.row.dispatchId))
    projections.push(
      await projectDispatchFleet(
        runtime,
        group.map((candidate) => candidate.row),
        new Map(
          group.map((candidate) => [
            candidate.row.dispatchId,
            projectWorkerAttentionInput(candidate.attention, now)
          ])
        ),
        now,
        { federatedRows: federated.filter((row) => ids.has(row.dispatch_id)), evidence, parties }
      )
    )
  }
  const reads = new Map<SessionWorkerActivityFacts[], ConnectorWorkerRead[]>()
  for (const { fleet, chatStatusRows } of projections) {
    for (const projected of fleet.workers) {
      const durable = fleet.durable.get(projected.dispatchId)
      const facts = bySession.get(sessionOf.get(projected.dispatchId) ?? '')
      if (!durable || !facts) {
        continue
      }
      const worker = await withStructuredLiveness(runtime, db, projected, durable)
      const state = sessionWorkerState(worker, durable)
      // Only a live worker's activity is read, and only its chat's row needs the structured identity.
      const known =
        state === 'working' &&
        worker.liveness.verdict === 'live' &&
        worker.stage.activity === 'unknown'
          ? workerChatSessionId(db, worker.dispatchId, durable)
          : null
      const read: ConnectorWorkerRead = {
        facts: {
          state,
          activity:
            state === 'working' ? sessionWorkerActivity(worker, known, chatStatusRows) : 'unknown',
          pendingQuestion: hasPendingQuestion(worker),
          helpersRunning: helpersOf.has(projected.dispatchId),
          chatSessionId: known
        },
        // A paired server's chat publishes its usage limit there, not here.
        local: worker.host.kind !== 'remote',
        dispatchId: worker.dispatchId,
        durable
      }
      facts.push(read.facts)
      reads.set(facts, [...(reads.get(facts) ?? []), read])
    }
  }
  for (const group of reads.values()) {
    withChatSessions(db, group)
  }
  return bySession
}

/**
 * Each running worker's chat session, read only where a usage limit could be named for its chat:
 * every running worker idle with nothing under it and none remote. One with none here (a terminal
 * worker) leaves nothing to name, so the workers after it are not read.
 */
export function withChatSessions(db: OrchestrationDb, group: readonly ConnectorWorkerRead[]): void {
  const running = group.filter(({ facts }) => sessionWorkerIsRunning(facts))
  const idle =
    running.length > 0 &&
    running.every(
      ({ facts, local }) =>
        local &&
        facts.state === 'working' &&
        !sessionWorkerIsWorking(facts) &&
        !facts.helpersRunning
    )
  for (const read of group) {
    if (!idle || !sessionWorkerIsRunning(read.facts)) {
      read.facts.chatSessionId = null
    }
  }
  if (!idle) {
    return
  }
  for (const { facts, dispatchId, durable } of running) {
    facts.chatSessionId ??= keptWorkerChatSessionId(db, dispatchId, durable)
    if (facts.chatSessionId === null) {
      return
    }
  }
}

/** Chat sessions the limit read resolved, misses included, by database, Dispatch and handle: a
 *  Dispatch's assignee and a handle's minted session don't change, so an idle worker whose row
 *  names no handle, or whose handle isn't in memory, costs its database reads once, not every poll.
 *  A miss kept too long names no limit, never a wrong one. */
const keptChatSessions = new WeakMap<OrchestrationDb, Map<string, string | null>>()
const KEPT_CHAT_SESSIONS_MAX = 256

function keptWorkerChatSessionId(
  db: OrchestrationDb,
  dispatchId: string,
  durable: FleetDurableWorker
): string | null {
  let kept = keptChatSessions.get(db)
  if (!kept) {
    kept = new Map()
    keptChatSessions.set(db, kept)
  }
  const key = JSON.stringify([dispatchId, durable.agentTerminalHandle ?? null])
  const known = kept.get(key)
  if (known !== undefined) {
    return known
  }
  const sessionId = workerChatSessionId(db, dispatchId, durable)
  const oldest = kept.size >= KEPT_CHAT_SESSIONS_MAX ? kept.keys().next() : null
  if (oldest && !oldest.done) {
    // The oldest goes first; a worker still asked about is read once more.
    kept.delete(oldest.value)
  }
  kept.set(key, sessionId)
  return sessionId
}

function workerChatSessionId(
  db: OrchestrationDb,
  dispatchId: string,
  durable: FleetDurableWorker
): string | null {
  // The listed row already carries the handle the Dispatch lookup would find; its identity is in memory.
  const handle = durable.agentTerminalHandle
  if (!handle) {
    return resolveStructuredWorkerForDispatch(db, dispatchId)?.sessionId ?? null
  }
  return resolveStructuredWorkerIdentity(handle, db)?.sessionId ?? chatAssigneeSessionId(handle)
}

/**
 * Conversations packed into projections no two of which share a pane or terminal handle across
 * conversations. A pane-bound status counts only when one projected worker owns its pane and handle,
 * so a projection holding one conversation's workers judges owners exactly as reading it alone did;
 * conversations that share none (the usual case) all fit one projection.
 */
function packConversations(
  candidates: readonly ConnectorWorkerCandidate[]
): ConnectorWorkerCandidate[][] {
  const bySession = new Map<string, ConnectorWorkerCandidate[]>()
  for (const candidate of candidates) {
    const group = bySession.get(candidate.sessionId) ?? []
    group.push(candidate)
    bySession.set(candidate.sessionId, group)
  }
  const packs: { owners: Map<string, string>; candidates: ConnectorWorkerCandidate[] }[] = []
  for (const [sessionId, group] of bySession) {
    const keys = group.flatMap(({ row }) => identityKeys(row))
    // One fleet page per pack, so no conversation's workers straddle a page's owner index.
    let pack = packs.find(
      (candidate) =>
        candidate.candidates.length + group.length <= ORCHESTRATION_FLEET_PAGE_MAX &&
        keys.every((key) => (candidate.owners.get(key) ?? sessionId) === sessionId)
    )
    if (!pack) {
      pack = { owners: new Map(), candidates: [] }
      packs.push(pack)
    }
    for (const key of keys) {
      pack.owners.set(key, sessionId)
    }
    pack.candidates.push(...group)
  }
  return packs.map((pack) => pack.candidates)
}

function identityKeys(row: ConnectorWorkerCandidate['row']): string[] {
  const identity = fleetWorkerIdentity(row)
  if (identity.kind === 'unidentifiable') {
    return []
  }
  const handle = `handle:${identity.terminalHandle}`
  return identity.kind === 'pane_and_terminal' ? [handle, `pane:${identity.paneKey}`] : [handle]
}
