import { z } from 'zod'
import { lazyZodSchema } from '../../../../shared/schema/lazy-zod-schema'
import { AGENT_STATUS_STALE_AFTER_MS } from '../../../../shared/agent-status/contracts/agent-status-freshness'
import type { OrchestrationCoordinatorKey } from '../addressing/orchestration-caller-identity'
import type { OrchestrationDb } from '../db/orchestration-db'
import { MESSAGE_TYPES } from '../db/orchestration-records'
import { exposeUtcTimestamp } from '../db/utc-timestamp'
import { currentRunCoordinatorOrcaSessionIdSql } from '../db/runs/run-coordinator-orca-session'
import {
  closedApproval,
  type WorkerApprovalPayload
} from '../../../../shared/orchestration/approvals/worker-approval-payload'
import { readApprovalReport } from '../workers/approvals/worker-approval-report'

const nullable = lazyZodSchema(() => z.string().nullable())
export const CrewAssignment = lazyZodSchema(() =>
  z.object({
    ordinal: z.number(),
    id: z.string(),
    run_id: z.string(),
    task_id: z.string(),
    assignee_handle: nullable,
    assignee_pane_key: nullable,
    assignee_orca_session_id: nullable,
    creator_handle: nullable,
    creator_pane_key: nullable,
    creator_orca_session_id: nullable,
    creator_dispatch_id: nullable,
    status: z.string(),
    completed_at: nullable,
    spec: z.string(),
    task_title: nullable,
    display_name: nullable,
    task_status: z.string(),
    coordinator_handle: nullable,
    coordinator_pane_key: nullable,
    coordinator_session: nullable,
    stage: nullable,
    agent: nullable,
    host_label: nullable,
    assignee_process: nullable,
    resource_incarnation: nullable,
    resource_host_scope: nullable
  })
)
export type CrewAssignmentRow = z.infer<typeof CrewAssignment>

// `+d.rowid`: the sort key must not steer the plan; a bare rowid makes SQLite scan for ORDER BY.
const assignmentColumns = `+d.rowid AS ordinal, d.id, d.run_id, d.task_id,
  d.assignee_handle, d.assignee_pane_key, d.assignee_orca_session_id,
  d.creator_handle, d.creator_pane_key, d.creator_orca_session_id, d.creator_dispatch_id,
  d.status, d.completed_at, t.spec, t.task_title, t.display_name, t.status AS task_status,
  r.coordinator_handle, r.coordinator_pane_key,
  ${currentRunCoordinatorOrcaSessionIdSql('r')} AS coordinator_session,
  d.process_incarnation AS assignee_process, w.stage, json_extract(w.start_options, '$.agent') AS agent, f.environment_name AS host_label, resource.process_incarnation AS resource_incarnation,
  resource.host_scope AS resource_host_scope`
const assignmentJoins = `JOIN tasks t ON t.id = d.task_id JOIN runs r ON r.id = d.run_id
  LEFT JOIN worker_dispatches w ON w.dispatch_id = d.id
  LEFT JOIN federated_dispatches f ON f.dispatch_id = d.id
  LEFT JOIN worker_terminal_resources resource ON resource.owner_dispatch_id = d.id`

const REMOTE_DISPATCH_ACTIVE = `rd.status IN ('pending', 'dispatched')
  AND rd.task_settled_here = 0
  AND (rd.worker_state IS NULL OR rd.worker_state NOT IN ('succeeded', 'failed', 'stopped', 'abandoned'))
  AND COALESCE(rl.state, 'open') = 'open'`
const remoteAssignmentColumns = `+rd.rowid AS ordinal, rd.dispatch_id AS id, rd.run_id, rd.task_id,
  NULL AS assignee_handle, NULL AS assignee_pane_key, NULL AS assignee_orca_session_id,
  rd.creator_handle, rd.creator_pane_key, rd.creator_orca_session_id, NULL AS creator_dispatch_id,
  CASE WHEN ${REMOTE_DISPATCH_ACTIVE} THEN rd.status
    WHEN rd.status IN ('pending', 'dispatched') THEN 'failed' ELSE rd.status END AS status,
  CASE WHEN ${REMOTE_DISPATCH_ACTIVE} THEN NULL ELSE rd.updated_at END AS completed_at,
  COALESCE(t.spec, '') AS spec, t.task_title, t.display_name, COALESCE(t.status, rd.status) AS task_status,
  r.coordinator_handle, r.coordinator_pane_key,
  ${currentRunCoordinatorOrcaSessionIdSql('r')} AS coordinator_session,
  NULL AS assignee_process, NULL AS stage, rd.agent,
  COALESCE(rl.server_name, rd.environment_id) AS host_label,
  NULL AS resource_incarnation, NULL AS resource_host_scope`
const remoteAssignmentJoins = `JOIN runs r ON r.id = rd.run_id
  LEFT JOIN tasks t ON t.id = rd.task_id
  LEFT JOIN remote_run_links rl ON rl.conversation_id = rd.conversation_id`

export function readCrewAssignments(db: OrchestrationDb, now: number): CrewAssignmentRow[] {
  const cutoff = new Date(now - AGENT_STATUS_STALE_AFTER_MS).toISOString()
  const sessionIds = db.dispatchLookup
    .listSessionDispatchesForPresentation(now)
    .map(({ dispatch }) => dispatch.id)
  return CrewAssignment.array().parse(
    db.db
      .prepare(`
    SELECT ${assignmentColumns} FROM dispatch_contexts d ${assignmentJoins}
    WHERE d.assignee_orca_session_id IS NULL AND d.status IN ('pending', 'dispatched')
    UNION ALL
    SELECT ${assignmentColumns} FROM dispatch_contexts d ${assignmentJoins}
    WHERE d.assignee_orca_session_id IS NULL AND d.status NOT IN ('pending', 'dispatched') AND julianday(d.completed_at) >= julianday(?)
      AND NOT EXISTS (SELECT 1 FROM dispatch_contexts newer WHERE newer.rowid > d.rowid
        AND ((d.assignee_orca_session_id IS NOT NULL AND newer.assignee_orca_session_id = d.assignee_orca_session_id)
          OR (d.assignee_handle IS NOT NULL AND newer.assignee_handle = d.assignee_handle)))
    UNION ALL
    SELECT ${assignmentColumns} FROM dispatch_contexts d ${assignmentJoins}
    WHERE d.id IN (SELECT value FROM json_each(?))
    UNION ALL
    SELECT ${remoteAssignmentColumns} FROM remote_dispatches rd ${remoteAssignmentJoins}
    WHERE (${REMOTE_DISPATCH_ACTIVE}) OR julianday(rd.updated_at) >= julianday(?)
    ORDER BY ordinal DESC
  `)
      .all(cutoff, JSON.stringify(sessionIds), cutoff)
  )
}

export function readCrewAssignmentIds(db: OrchestrationDb, ids: string[]): CrewAssignmentRow[] {
  if (!ids.length) {
    return []
  }
  const encoded = JSON.stringify(ids)
  return CrewAssignment.array().parse(
    db.db
      .prepare(`SELECT ${assignmentColumns}
    FROM dispatch_contexts d ${assignmentJoins}
    WHERE d.id IN (SELECT value FROM json_each(?))
    UNION ALL
    SELECT ${remoteAssignmentColumns}
    FROM remote_dispatches rd ${remoteAssignmentJoins}
    WHERE rd.dispatch_id IN (SELECT value FROM json_each(?))`)
      .all(encoded, encoded)
  )
}

const Traffic = lazyZodSchema(() =>
  z.object({
    peer: z.string(),
    direction: z.enum(['to', 'from']),
    sequence: z.number(),
    body: z.string(),
    created_at: z.string()
  })
)
export type CrewTraffic = z.infer<typeof Traffic>

// Only an agent's own words can be a row's latest line: Orca's failure notices (escalations), empty setup
// receipts and rejected lifecycle rewrites carry IDs or nothing. Heartbeat stays its own term so the
// partial message indexes still match; octet_length avoids reading long bodies.
const ADMITTED_TRAFFIC = `type <> 'heartbeat'
  AND type IN ('status', 'dispatch', 'worker_done', 'merge_ready', 'handoff', 'decision_gate', 'question')
  AND octet_length(body) > 0
  AND NOT (payload IS NOT NULL AND json_valid(payload)
    AND json_type(payload, '$._orcaLifecycleRejection.code') IS 'text'
    AND json_type(payload, '$._orcaLifecycleRejection.reason') IS 'text')`

/** Each peer's newest message per direction, so a row keeps the peer's last reply even after a newer send.
 *  Pair maxima follow enumeration, so a busy mailbox cannot crowd out its quieter peers. */
export function readCrewTraffic(
  db: OrchestrationDb,
  aliases: string[],
  cutoff: string
): CrewTraffic[] {
  return Traffic.array().parse(
    db.db
      .prepare(`
    WITH traffic AS (
      SELECT to_handle AS peer, 'to' AS direction, sequence
      FROM messages WHERE from_handle IN (SELECT value FROM json_each(?))
        AND julianday(created_at) >= julianday(?) AND ${ADMITTED_TRAFFIC}
      UNION ALL
      SELECT from_handle AS peer, 'from' AS direction, sequence
      FROM messages WHERE to_handle IN (SELECT value FROM json_each(?))
        AND julianday(created_at) >= julianday(?) AND ${ADMITTED_TRAFFIC}
    ), peers AS (SELECT peer, direction, MAX(sequence) AS sequence FROM traffic GROUP BY peer, direction)
    SELECT traffic.peer, traffic.direction, traffic.sequence, winner.body, winner.created_at
    FROM peers JOIN traffic ON traffic.peer = peers.peer AND traffic.direction = peers.direction
      AND traffic.sequence = peers.sequence
    JOIN messages winner ON winner.sequence = traffic.sequence
    ORDER BY traffic.sequence DESC
  `)
      .all(JSON.stringify(aliases), cutoff, JSON.stringify(aliases), cutoff)
  )
}

const WORKER_ENDED = {
  by: 'worker-ended',
  decision: null,
  reason: null,
  reasonDelivered: false
} as const

// Why a bound: one coordinator's approvals, the still-open ones first, then the newest receipts.
const CREW_APPROVAL_ROWS = 100

const STOP_REPORT_ID = `id LIKE 'msg\\_stop\\_%' ESCAPE '\\'`
// Every type is named so the index can seek by sequence.
const STOP_REPORT = `type IN (${MESSAGE_TYPES.map((type) => `'${type}'`).join(', ')}) AND ${STOP_REPORT_ID}`
// Each type costs a seek per lookup, so a lookup tries only those some report has.
const STOP_REPORT_TYPES = `SELECT value FROM json_each('${JSON.stringify(MESSAGE_TYPES)}')
  WHERE EXISTS (SELECT 1 FROM messages INDEXED BY idx_messages_stop_reports_type_seq
    WHERE type = value AND ${STOP_REPORT_ID})`

const APPROVAL_REPORT = `payload LIKE '%"approval":%' AND json_valid(payload)
  AND json_type(payload, '$.approval') = 'object'`
const APPROVAL_COLUMNS = `sequence, created_at,
  json_extract(payload, '$.approval.approvalId') AS approval_id`
// Walk the shorter list, counting reports no further than the mail. CROSS JOIN tests the choice first,
// so the other branch never starts. Neither opens the party's other mail; a correlated condition on
// the mailbox walk would, as SQLite tests those only after the payload.
const OWN_APPROVAL_REPORTS = `mail AS MATERIALIZED (
    SELECT COUNT(*) AS total, MIN(sequence) AS oldest
    FROM messages INDEXED BY idx_messages_to_handle_sequence
    WHERE to_handle IN (SELECT value FROM json_each(?1))),
  walk AS MATERIALIZED (
    SELECT COUNT(*) >= (SELECT total FROM mail) AS by_mail FROM (
      SELECT 1 FROM messages INDEXED BY idx_messages_stop_reports_type_seq
      WHERE ${STOP_REPORT} AND sequence >= (SELECT oldest FROM mail)
      LIMIT (SELECT total FROM mail))),
  own_reports AS (
    SELECT ${APPROVAL_COLUMNS} FROM walk
    CROSS JOIN (SELECT sequence AS mail_sequence FROM messages INDEXED BY idx_messages_to_handle_sequence
      WHERE to_handle IN (SELECT value FROM json_each(?1)))
    CROSS JOIN messages INDEXED BY idx_messages_stop_reports_type_seq
    WHERE by_mail AND type IN (${STOP_REPORT_TYPES}) AND ${STOP_REPORT_ID}
      AND sequence = mail_sequence AND ${APPROVAL_REPORT}
    UNION ALL
    SELECT ${APPROVAL_COLUMNS} FROM walk
    CROSS JOIN messages INDEXED BY idx_messages_to_handle_sequence
    WHERE NOT by_mail AND to_handle IN (SELECT value FROM json_each(?1))
      AND +sequence IN (SELECT sequence FROM messages INDEXED BY idx_messages_stop_reports_type_seq
        WHERE ${STOP_REPORT} AND sequence >= (SELECT oldest FROM mail))
      AND ${APPROVAL_REPORT})`

/** Each worker approval's newest report to this party, oldest first: receipts are the chat's
 *  history, so they stay. Only Orca's own stop reports count, never a payload a worker sent itself. */
export function readCrewApprovals(
  db: OrchestrationDb,
  aliases: string[]
): { approval: WorkerApprovalPayload; at: string; askedAt: string }[] {
  const approvalEnded = `(d.status IS NOT NULL AND d.status NOT IN ('pending', 'dispatched'))
    OR (rd.dispatch_id IS NOT NULL AND NOT (${REMOTE_DISPATCH_ACTIVE}))`
  const rows = z
    .object({
      id: z.string(),
      payload: z.string(),
      created_at: z.string(),
      asked_at: z.string(),
      asked_sequence: z.number(),
      ended: z.number(),
      ended_at: z.string()
    })
    .array()
    .parse(
      db.db
        .prepare(`WITH ${OWN_APPROVAL_REPORTS}, newest AS (
          SELECT MAX(sequence) AS sequence, MIN(created_at) AS asked_at, MIN(sequence) AS asked_sequence
          FROM own_reports GROUP BY approval_id)
        SELECT reports.id, reports.payload, reports.created_at, newest.asked_at, newest.asked_sequence,
          ${approvalEnded} AS ended,
          COALESCE(d.completed_at, rd.updated_at, reports.created_at) AS ended_at
        -- CROSS JOIN keeps newest as the outer loop; stale stats once nested it inside the report scan.
        FROM newest CROSS JOIN messages reports ON reports.sequence = newest.sequence
        LEFT JOIN dispatch_contexts d ON d.id = json_extract(reports.payload, '$.approval.worker.dispatchId')
        LEFT JOIN remote_dispatches rd ON rd.dispatch_id = json_extract(reports.payload, '$.approval.worker.dispatchId')
        LEFT JOIN remote_run_links rl ON rl.conversation_id = rd.conversation_id
        -- The bound never hides one still waiting on an answer.
        ORDER BY (json_extract(reports.payload, '$.approval.state') = 'open'
            AND NOT (${approvalEnded})) DESC,
          reports.sequence DESC
        LIMIT ${CREW_APPROVAL_ROWS}`)
        .all(JSON.stringify(aliases))
    )
    .toSorted((a, b) => a.asked_sequence - b.asked_sequence)
  const shown: { approval: WorkerApprovalPayload; at: string; askedAt: string }[] = []
  for (const row of rows) {
    const approval = readApprovalReport(row)
    if (!approval) {
      continue
    }
    // A prompt is answerable only while its Dispatch runs: once that ends it is closed, and a
    // terminal that is gone, or a close no one named, was the worker ending.
    const ended =
      row.ended === 1 &&
      (approval.state === 'open' ||
        approval.outcome?.by === 'terminal-only' ||
        approval.outcome?.by === 'unknown')
    const at = ended ? row.ended_at : row.created_at
    shown.push({
      approval: ended ? closedApproval(approval, WORKER_ENDED) : approval,
      at: exposeUtcTimestamp(at) ?? at,
      askedAt: exposeUtcTimestamp(row.asked_at) ?? row.asked_at
    })
  }
  return shown
}

export function readCrewQuestions(db: OrchestrationDb, aliases: string[]) {
  return z
    .object({ dispatch_id: z.string(), body: z.string(), created_at: z.string() })
    .array()
    .parse(
      db.db
        .prepare(`SELECT q.dispatch_id, m.body, m.created_at FROM question_threads q INDEXED BY idx_crew_pending_questions
      CROSS JOIN messages m ON m.id = q.message_id
      WHERE q.status = 'pending' AND m.to_handle IN (SELECT value FROM json_each(?)) ORDER BY m.sequence DESC
    `)
        .all(JSON.stringify(aliases))
    )
}

export function readCrewRuns(db: OrchestrationDb, addresses: string[]) {
  const ids = addresses
    .filter((address) => address.startsWith('run:'))
    .map((address) => address.slice(4))
  return z
    .object({ id: z.string(), handle: nullable, pane: nullable, session: nullable })
    .array()
    .parse(
      db.db
        .prepare(`SELECT id, coordinator_handle AS handle, coordinator_pane_key AS pane,
      ${currentRunCoordinatorOrcaSessionIdSql('runs')} AS session FROM runs
      WHERE id IN (SELECT value FROM json_each(?))`)
        .all(JSON.stringify(ids))
    )
}

export function readCrewOwnedRunAddresses(
  db: OrchestrationDb,
  party: OrchestrationCoordinatorKey,
  legacyOwner?: () => ReturnType<OrchestrationDb['runs']['getLegacyAdoptedRunMailboxOwner']>
): string[] {
  const ids = new Set(
    party.terminalHandle
      ? db.runs.getRunMailboxOwnerIdsForHandle(party.terminalHandle, legacyOwner?.())
      : []
  )
  for (const run of db.runs.runsBoundToCoordinator(party)) {
    ids.add(run.id)
  }
  return [...ids].map((id) => `run:${id}`)
}
