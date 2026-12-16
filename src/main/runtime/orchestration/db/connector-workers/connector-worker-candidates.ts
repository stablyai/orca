// The durable half of "are a connector conversation's workers still running": every read it needs, for many
// chats in one pass, with no runtime state, so the orchestration reader thread can run it.
import { ORCHESTRATION_SESSION_WORKERS_LIMIT } from '../../../../../shared/orchestration-session-workers'
import { resolveFleetWorkerOutcome } from '../../../../../shared/orchestration/fleet/orchestration-fleet-outcome-resolution'
import type { OrchestrationDbConnection } from '../orchestration-db'
import {
  projectWorkerAttentionInput,
  readWorkerAttentionInputs,
  type WorkerAttentionInput
} from '../worker-terminal/worker-terminal-attention-query'
import { listWorkerTerminalResources } from '../worker-terminal/worker-terminal-listing'
import { listFederatedDispatchesByIds } from '../../legacy-remote-home/federated-dispatch-store'
import type { FederatedDispatchRow } from '../orchestration-records'
import { readSessionPartyRows, type SessionPartyRows } from '../worker-terminal/session-party-rows'
import {
  formatOrcaSessionAddress,
  isOrcaSessionId,
  parseOrcaSessionAddress
} from '../../../../../shared/agent-session/identity/orca-session-address'

export type ConnectorWorkerRow = ReturnType<typeof listWorkerTerminalResources>[number]

const LISTING_CHUNK = 500

/** The workers that may still run, and the paired-host rows of those started on one. */
export type ConnectorWorkerCandidates = {
  candidates: ConnectorWorkerCandidate[]
  federated: FederatedDispatchRow[]
  /** For each chat a candidate is assigned to, the two rows that name its party. */
  chatParties: SessionPartyRows[]
}

/** A worker that may still run, with what its live projection needs from the database. */
export type ConnectorWorkerCandidate = {
  sessionId: string
  row: ConnectorWorkerRow
  attention: WorkerAttentionInput
}

// Each chat's newest Dispatches through its own index, as readSessionWorkers reads them; connector ones only.
const CONNECTOR_DISPATCHES_SQL = `
  SELECT s.value AS session_id, d.id AS dispatch_id
    FROM json_each(?1) s
    JOIN dispatch_contexts d ON d.rowid IN (
      SELECT rowid FROM dispatch_contexts
       WHERE creator_orca_session_id = s.value
       ORDER BY rowid DESC LIMIT ?2
    )
   WHERE d.creator_turn_source = 'connector'`

const DISPATCHES_SINCE_SQL = `
  SELECT s.value AS session_id, d.id AS dispatch_id
    FROM json_each(?1) s
    JOIN dispatch_contexts d ON d.rowid IN (
      SELECT rowid FROM dispatch_contexts
       WHERE creator_orca_session_id = s.value AND status IN ('pending', 'dispatched')
      UNION
      SELECT rowid FROM (
        SELECT rowid FROM dispatch_contexts
         WHERE creator_orca_session_id = s.value
         ORDER BY rowid DESC LIMIT ?2
      )
    )
   WHERE d.created_at >= ?3`

/**
 * These chats' connector-started workers that may still run. A worker settled by its stop or its
 * outcome reads as finished whatever its host says, so it is left out here; liveness, which needs
 * the runtime, decides the rest.
 */
export function readConnectorWorkerCandidates(
  connection: OrchestrationDbConnection,
  sessionIds: readonly string[],
  now: number,
  since?: string
): ConnectorWorkerCandidates {
  const none = { candidates: [], federated: [], chatParties: [] }
  if (sessionIds.length === 0) {
    return none
  }
  const sessionByDispatch = new Map<string, string>()
  const uniqueJson = JSON.stringify([...new Set(sessionIds)])
  const dispatchRows =
    since !== undefined
      ? connection.db
          .prepare(DISPATCHES_SINCE_SQL)
          .all(uniqueJson, ORCHESTRATION_SESSION_WORKERS_LIMIT, since)
      : connection.db
          .prepare(CONNECTOR_DISPATCHES_SQL)
          .all(uniqueJson, ORCHESTRATION_SESSION_WORKERS_LIMIT)
  for (const row of dispatchRows) {
    if (typeof row.session_id === 'string' && typeof row.dispatch_id === 'string') {
      sessionByDispatch.set(row.dispatch_id, row.session_id)
    }
  }
  if (sessionByDispatch.size === 0) {
    return none
  }
  const ids = [...sessionByDispatch.keys()]
  const rows: ConnectorWorkerRow[] = []
  // The listing binds one variable per id; a first watch of every recent chat can name thousands.
  for (let offset = 0; offset < ids.length; offset += LISTING_CHUNK) {
    rows.push(
      ...listWorkerTerminalResources.call(connection, {
        dispatchIds: ids.slice(offset, offset + LISTING_CHUNK)
      })
    )
  }
  const attention = readWorkerAttentionInputs(
    connection,
    rows.map((row) => row.dispatchId)
  )
  const candidates = rows.flatMap((row) => {
    const input = attention.get(row.dispatchId)
    const sessionId = sessionByDispatch.get(row.dispatchId)
    if (!input || !sessionId || isSettled(row, input, now)) {
      return []
    }
    return [{ sessionId, row, attention: input }]
  })
  return {
    candidates,
    federated: listFederatedDispatchesByIds.call(
      connection,
      candidates.map((candidate) => candidate.row.dispatchId)
    ),
    chatParties: readChatParties(connection, candidates)
  }
}

// What resolveOrcaSessionParty reads for a chat assignee; a chat is no worker, so both usually miss.
function readChatParties(
  connection: OrchestrationDbConnection,
  candidates: readonly ConnectorWorkerCandidate[]
): SessionPartyRows[] {
  return readSessionPartyRows.call(
    connection,
    candidates.flatMap(({ row }) => {
      const chat = row.agentTerminalHandle ? parseOrcaSessionAddress(row.agentTerminalHandle) : null
      return chat ? [chat] : []
    })
  )
}

// The settled half of sessionWorkerState, which no liveness verdict overrides.
function isSettled(row: ConnectorWorkerRow, input: WorkerAttentionInput, now: number): boolean {
  if (row.workerState === 'stopped' || row.workerState === 'abandoned') {
    return true
  }
  const outcome = resolveFleetWorkerOutcome({
    attemptOutcome: projectWorkerAttentionInput(input, now).outcome,
    workerState: row.workerState,
    dispatchStatus: row.dispatchStatus
  })
  return outcome === 'succeeded' || outcome === 'failed'
}

export type BotRunWorkerMailArgs = {
  sessionId: string
  since: string
  messageIds: readonly string[]
}
export type BotRunWorkerMailResult = {
  hasDispatches: boolean
  matchedMessageIds: string[]
  hasUnreadMail: boolean
  hasUnreportedOpenDispatch: boolean
}

const RUN_DISPATCHES_SQL = `SELECT id, run_id, status, assignee_handle, assignee_orca_session_id FROM dispatch_contexts WHERE rowid IN (SELECT rowid FROM dispatch_contexts WHERE creator_orca_session_id = ?1 AND status IN ('pending', 'dispatched') UNION SELECT rowid FROM (SELECT rowid FROM dispatch_contexts WHERE creator_orca_session_id = ?1 ORDER BY rowid DESC LIMIT ?3)) AND created_at >= ?2`
const MESSAGES_BY_ID_SQL = `SELECT id, from_handle, payload FROM messages WHERE id IN (SELECT value FROM json_each(?1))`
const UNREAD_MAIL_SQL = `SELECT from_handle, payload FROM messages WHERE to_handle IN (SELECT value FROM json_each(?1)) AND read = 0`
const READ_MAIL_SQL = `SELECT from_handle, payload FROM (SELECT from_handle, payload, created_at FROM messages WHERE to_handle = ?1 AND read = 1 AND type != 'heartbeat' ORDER BY sequence DESC LIMIT ?3) WHERE created_at >= ?2`

/** Format a Unix ms timestamp as SQLite datetime('now') UTC text (second precision). */
export function sqliteUtcDateTime(ms: number): string {
  return new Date(Math.floor(ms / 1000) * 1000).toISOString().slice(0, 19).replace('T', ' ')
}

function payloadDispatchId(payload: unknown): string | null {
  try {
    const p: unknown = typeof payload === 'string' && payload ? JSON.parse(payload) : null
    return p && typeof p === 'object' && 'dispatchId' in p && typeof p.dispatchId === 'string'
      ? p.dispatchId
      : null
  } catch {
    return null
  }
}

export function readBotRunWorkerMail(
  connection: OrchestrationDbConnection,
  args: BotRunWorkerMailArgs
): BotRunWorkerMailResult {
  const dispatches = connection.db
    .prepare(RUN_DISPATCHES_SQL)
    .all(args.sessionId, args.since, ORCHESTRATION_SESSION_WORKERS_LIMIT)
  if (dispatches.length === 0) {
    return {
      hasDispatches: false,
      matchedMessageIds: [],
      hasUnreadMail: false,
      hasUnreportedOpenDispatch: false
    }
  }
  const dispatchIds = new Set<string>()
  const handles = new Set<string>()
  const mailboxes = new Set<string>(
    isOrcaSessionId(args.sessionId) ? [formatOrcaSessionAddress(args.sessionId)] : []
  )
  const openHandlesByDispatch = new Map<string, Set<string>>()
  const add = (set: Set<string>, v: unknown, fmt = (s: string) => s) =>
    typeof v === 'string' && v ? set.add(fmt(v)) : undefined
  for (const r of dispatches) {
    const dh = new Set<string>()
    add(dispatchIds, r.id)
    add(dh, r.id, (id) => `dispatch:${id}`)
    add(mailboxes, r.run_id, (id) => `run:${id}`)
    add(dh, r.assignee_handle)
    if (
      typeof r.assignee_orca_session_id === 'string' &&
      isOrcaSessionId(r.assignee_orca_session_id)
    ) {
      dh.add(formatOrcaSessionAddress(r.assignee_orca_session_id))
    }
    dh.forEach((h) => handles.add(h))
    if (typeof r.id === 'string' && (r.status === 'pending' || r.status === 'dispatched')) {
      openHandlesByDispatch.set(r.id, dh)
    }
  }
  const match = (fromHandle: unknown, payload: unknown) => {
    const pd = payloadDispatchId(payload)
    return pd ? dispatchIds.has(pd) : typeof fromHandle === 'string' && handles.has(fromHandle)
  }
  const matchedMessageIds = args.messageIds.length
    ? connection.db
        .prepare(MESSAGES_BY_ID_SQL)
        .all(JSON.stringify([...new Set(args.messageIds)]))
        .flatMap((r) => (typeof r.id === 'string' && match(r.from_handle, r.payload) ? [r.id] : []))
    : []
  const hasUnreadMail = connection.db
    .prepare(UNREAD_MAIL_SQL)
    .all(JSON.stringify([...mailboxes]))
    .some((r) => match(r.from_handle, r.payload))
  let hasUnreportedOpenDispatch = false
  if (!hasUnreadMail && openHandlesByDispatch.size > 0) {
    const stmt = connection.db.prepare(READ_MAIL_SQL)
    const reportedFrom = new Set<string>()
    const reportedDispatch = new Set<string>()
    for (const mb of mailboxes) {
      for (const r of stmt.all(mb, args.since, ORCHESTRATION_SESSION_WORKERS_LIMIT)) {
        const pd = payloadDispatchId(r.payload)
        if (pd) {
          reportedDispatch.add(pd)
        } else if (typeof r.from_handle === 'string') {
          reportedFrom.add(r.from_handle)
        }
      }
    }
    hasUnreportedOpenDispatch = [...openHandlesByDispatch.entries()].some(
      ([id, dh]) => !reportedDispatch.has(id) && ![...dh].some((h) => reportedFrom.has(h))
    )
  }
  return { hasDispatches: true, matchedMessageIds, hasUnreadMail, hasUnreportedOpenDispatch }
}
