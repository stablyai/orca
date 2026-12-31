import { ORCA_SESSION_ADDRESS_PREFIX } from '#shared/agent-session/identity/orca-session-address-prefix'
import { REMOTE_DISPATCH_SETTLED_SQL } from '../questions/question-states-read'
import { ABANDONED_HERE } from '../remote-owned/remote-dispatch-records'
import type { OrchestrationDbConnection } from '../orchestration-db'
import { ORCHESTRATION_DELIVERY_BATCH_LIMIT } from '../messages/mailbox-routing-page'

// Both recovery and follow-up checks must see the same current mailboxes.
// ?1 holds chat handles and ?3 their session IDs, including the /clear root.
const CHAT_MAILBOXES = `WITH boxes AS (
  SELECT value FROM json_each(?1)
  UNION ALL
  SELECT 'run:' || r.id FROM json_each(?3) a
  CROSS JOIN runs r ON r.legacy = 0 AND unlikely(r.coordinator_orca_session_id = +a.value)
  WHERE r.coordinator_orca_session_id_generation = r.consumer_generation
)`

const OLD_HANDOFF = `m.created_at < datetime('now', '-1 day')`

// A newer turn may have displaced an end without a worker report. Start from this bot's requests and
// skip ended ones before reading mail. The account-switch reconciler owns requests held on a limit.
// An old one from a paired computer stays open: only a reply can end it there, and that asks for a redo.
function readChatHandoffs(
  db: OrchestrationDbConnection,
  chat: string,
  botId: string,
  sessions: string
) {
  return db.db
    .prepare(
      `${CHAT_MAILBOXES}
         SELECT m.id, m.sequence, o.outcome IS NOT NULL AS answered, ${OLD_HANDOFF} AS old
         FROM bot_requests r INDEXED BY idx_bot_requests_to_bot
         LEFT JOIN bot_request_outcomes o ON o.message_id = r.message_id
         CROSS JOIN messages m ON m.id = r.message_id
         WHERE r.to_bot_id = ?2 AND r.purpose = 'handoff' AND o.ended_at IS NULL
           AND m.type = 'handoff' AND m.read = 1 AND m.to_handle IN (SELECT value FROM boxes)
           AND (o.outcome IN ('answered', 'posted') OR
             (o.outcome IS NULL AND json_valid(r.record) AND json_extract(r.record, '$.limitTurn') IS NULL
               AND NOT (${OLD_HANDOFF} AND EXISTS (
                 SELECT 1 FROM peer_mail_messages p
                 JOIN peer_mail_conversations c ON c.conversation_id = p.conversation_id
                 WHERE p.message_id = m.id AND c.role = 'peer'))))`
    )
    .all(chat, botId, sessions)
}

// A remote start holds the chat before the server returns a Dispatch. A closed link
// keeps its history, but no longer holds work here, nor does a start that never left
// this Orca. Include inherited Runs as well.
function remoteWorkPending(db: OrchestrationDbConnection, sessions: string): boolean {
  return (
    db.db
      .prepare(
        `WITH chat AS (SELECT value FROM json_each(?)),
       owned AS (
         SELECT r.id FROM chat a
         CROSS JOIN runs r ON r.legacy = 0 AND unlikely(r.coordinator_orca_session_id = +a.value)
         WHERE r.coordinator_orca_session_id_generation = r.consumer_generation
       )
       SELECT 1 FROM remote_dispatches rd
       JOIN remote_run_links l ON l.conversation_id = rd.conversation_id AND l.state = 'open'
       WHERE (rd.creator_orca_session_id IN chat OR rd.run_id IN owned)
         AND rd.task_settled_here <> ${ABANDONED_HERE} AND ${REMOTE_DISPATCH_SETTLED_SQL} IS NOT TRUE
       UNION ALL
       SELECT 1 FROM remote_run_links l INDEXED BY idx_remote_run_links_open
       CROSS JOIN remote_placements p ON p.conversation_id = l.conversation_id
       WHERE l.state = 'open' AND p.state = 'reserved' AND p.never_sent_at IS NULL
         AND (p.creator_orca_session_id IN chat OR p.run_id IN owned)
       LIMIT 1`
      )
      .get(sessions) !== undefined
  )
}

// A remote worker's report has no local dispatch_contexts row or handoff link, so once it lands
// and no other work remains, recover open chat handoffs the same way an idle turn does.
function hasRemoteReport(
  db: OrchestrationDbConnection,
  sessions: string,
  reportsJson: string
): boolean {
  return (
    db.db
      .prepare(
        `WITH chat AS (SELECT value FROM json_each(?1))
       SELECT 1 FROM json_each(?2) taken
       CROSS JOIN messages m ON m.id = taken.value
       CROSS JOIN message_dispatch_provenance p ON p.message_id = m.id
       CROSS JOIN remote_dispatches rd ON rd.dispatch_id = p.dispatch_id
       CROSS JOIN runs r ON r.id = rd.run_id
       WHERE m.type = 'worker_done' AND m.read = 1 AND m.run_id = r.id AND m.to_handle = 'run:' || r.id
         AND (rd.creator_orca_session_id IN chat
           OR (r.legacy = 0 AND r.coordinator_orca_session_id_generation = r.consumer_generation
             AND r.coordinator_orca_session_id IN chat))
       LIMIT 1`
      )
      .get(sessions, reportsJson) !== undefined
  )
}

// Local worker_done reports in this turn whose attempt did not settle cleanly: keep their
// linked handoffs open instead of letting a sibling remote report settle them via idle recovery.
function unsettledLocalReportHandoffs(
  db: OrchestrationDbConnection,
  reportsJson: string
): Set<string> {
  const rows = db.db
    .prepare(
      `SELECT DISTINCT d.handoff_message_id AS id FROM json_each(?1) taken
       CROSS JOIN messages m ON m.id = taken.value
       CROSS JOIN message_dispatch_provenance p ON p.message_id = m.id
       CROSS JOIN dispatch_contexts d ON d.id = p.dispatch_id
       LEFT JOIN tasks t ON t.id = d.task_id
       LEFT JOIN attempt_observation_facts f
         ON f.id = 'worker_report:' || m.id AND f.dispatch_id = d.id AND f.task_id = d.task_id
         AND f.facet = 'worker_report' AND json_valid(f.payload)
       WHERE m.type = 'worker_done' AND m.read = 1 AND d.handoff_message_id IS NOT NULL
         AND (
           f.payload IS NOT NULL
           AND json_extract(f.payload, '$.status') = 'accepted'
           AND json_extract(f.payload, '$.outcome') = 'succeeded'
           AND d.status = 'completed' AND t.status = 'completed'
           AND NOT EXISTS (SELECT 1 FROM dispatch_contexts newer
                            WHERE newer.task_id = d.task_id AND newer.rowid > d.rowid)
         ) IS NOT TRUE`
    )
    .all(reportsJson)
  return new Set(rows.flatMap(({ id }) => (typeof id === 'string' ? [id] : [])))
}

/** Another request or a person's turn can displace the handoff a worker was started on.
 *  With worker mail, only an accepted report of the current attempt can recover the link. */
export function readWorkerHandoffs(
  db: OrchestrationDbConnection,
  {
    botId,
    handles,
    reports,
    checkRemote
  }: { botId: string; handles: string[]; reports: string[]; checkRemote?: boolean }
): { ids: string[]; answered?: string[]; old?: string[]; otherReports: string[] } | null {
  if (!handles.every((handle) => handle.startsWith(ORCA_SESSION_ADDRESS_PREFIX))) {
    return null
  }
  const chat = JSON.stringify(handles)
  const sessions = JSON.stringify(
    handles.map((handle) => handle.slice(ORCA_SESSION_ADDRESS_PREFIX.length))
  )
  if (checkRemote && remoteWorkPending(db, sessions)) {
    return null
  }
  const empty = checkRemote ? { ids: [], otherReports: [] } : null
  const reportsJson = JSON.stringify(reports)
  const superseded =
    reports.length === 0 || hasRemoteReport(db, sessions, reportsJson)
      ? readChatHandoffs(db, chat, botId, sessions)
      : undefined
  const reported =
    superseded ??
    db.db
      .prepare(
        `WITH chat AS (SELECT value FROM json_each(?))
       SELECT DISTINCT h.id, h.sequence FROM json_each(?) taken
       CROSS JOIN messages m ON m.id = taken.value
       CROSS JOIN attempt_observation_facts f ON f.id = 'worker_report:' || m.id
       CROSS JOIN message_dispatch_provenance p ON p.message_id = m.id AND p.dispatch_id = f.dispatch_id
       CROSS JOIN dispatch_contexts d ON d.id = f.dispatch_id AND d.task_id = f.task_id
       CROSS JOIN tasks t ON t.id = d.task_id
       CROSS JOIN runs r ON r.id = d.run_id
       CROSS JOIN messages h ON h.id = d.handoff_message_id
       CROSS JOIN bot_requests b ON b.message_id = h.id
       WHERE m.type = 'worker_done' AND m.read = 1 AND m.run_id = r.id AND m.to_handle = 'run:' || r.id
         AND f.facet = 'worker_report' AND json_valid(f.payload)
         AND json_extract(f.payload, '$.status') = 'accepted'
         AND json_extract(f.payload, '$.outcome') = 'succeeded'
         AND d.status = 'completed' AND t.status = 'completed'
         AND NOT EXISTS (SELECT 1 FROM dispatch_contexts newer
                          WHERE newer.task_id = d.task_id AND newer.rowid > d.rowid)
         AND d.creator_orca_session_id IN chat
         AND r.coordinator_orca_session_id_generation = r.consumer_generation
         AND r.coordinator_orca_session_id IN chat
         AND b.to_bot_id = ? AND b.purpose = 'handoff' AND h.read = 1
         AND NOT EXISTS (SELECT 1 FROM bot_request_outcomes o WHERE o.message_id = h.id)
         AND (h.to_handle IN (SELECT value FROM json_each(?)) OR (h.to_handle = 'run:' || h.run_id AND EXISTS (
           SELECT 1 FROM runs origin WHERE origin.id = h.run_id
             AND origin.coordinator_orca_session_id_generation = origin.consumer_generation
             AND origin.coordinator_orca_session_id IN chat)))`
      )
      .all(sessions, reportsJson, botId, chat)
  if (reported.length === 0 || (!checkRemote && remoteWorkPending(db, sessions))) {
    return empty
  }

  // Look for sibling workers, including inherited Runs, and any replies still on the way.
  // Leave deliverable status requests visible: a new request stops follow-up mail deferring this one.
  const pending = db.db
    .prepare(
      `${CHAT_MAILBOXES}
       SELECT CASE WHEN m.type <> 'status' OR (m.reply_to IS NULL AND m.thread_id IS NULL AND (
                     NOT EXISTS (SELECT 1 FROM bot_requests b WHERE b.message_id = m.id)
                     OR EXISTS (SELECT 1 FROM structured_mail_sends s WHERE s.message_id = m.id)))
                   THEN m.id END AS id, m.type, p.dispatch_id, d.handoff_message_id, child.sequence AS child,
              CASE WHEN json_valid(c.record) THEN json_extract(c.record, '$.answersRequest') END AS parent_id
       FROM boxes box
       CROSS JOIN messages m INDEXED BY idx_messages_unread_current_inbox_type ON m.to_handle = box.value
       LEFT JOIN message_dispatch_provenance p ON p.message_id = m.id
       LEFT JOIN dispatch_contexts d ON d.id = p.dispatch_id
       LEFT JOIN bot_requests c ON c.message_id = COALESCE(m.reply_to, m.thread_id) AND c.from_bot_id = ?2
         AND c.purpose IN ('question', 'handoff')
       LEFT JOIN messages child ON child.id = c.message_id
       WHERE m.read = 0 AND m.delivery_contract = 'current_delivery'
         AND m.type IN ('worker_done', 'escalation', 'status', 'merge_ready', 'handoff', 'decision_gate', 'question')
       UNION ALL
       SELECT NULL, 'active', d.id, d.handoff_message_id, NULL, NULL
       FROM json_each(?3) a
       CROSS JOIN dispatch_contexts d INDEXED BY idx_dispatch_active_creator_orca_session
         ON d.creator_orca_session_id = +a.value
       WHERE d.status IN ('pending', 'dispatched')
       UNION ALL
       SELECT NULL, 'active', d.id, d.handoff_message_id, NULL, NULL
       FROM json_each(?3) a
       CROSS JOIN runs r ON r.coordinator_orca_session_id = +a.value
       CROSS JOIN dispatch_contexts d ON d.run_id = r.id
       WHERE d.status IN ('pending', 'dispatched')
         AND d.creator_orca_session_id IS NOT r.coordinator_orca_session_id
       UNION ALL
       SELECT NULL, 'child', NULL, NULL, child.sequence, json_extract(c.record, '$.answersRequest')
       FROM json_each(?1) a
       CROSS JOIN open_bot_requests o ON o.from_handle = a.value
       CROSS JOIN bot_requests c ON c.message_id = o.message_id AND c.from_bot_id = ?2
       CROSS JOIN messages child ON child.id = c.message_id
       WHERE c.purpose <> 'handoff' OR json_extract(c.record, '$.group') IS NULL
       LIMIT ?`
    )
    .all(chat, botId, sessions, ORCHESTRATION_DELIVERY_BATCH_LIMIT + 1)
  if (pending.length > ORCHESTRATION_DELIVERY_BATCH_LIMIT) {
    return empty
  }
  // With no report tying the turn to one worker, wait for the whole chat to be idle.
  if (superseded && pending.some((row) => row.type === 'active')) {
    return empty
  }
  const waiting =
    superseded && reports.length > 0
      ? unsettledLocalReportHandoffs(db, reportsJson)
      : new Set<string>()
  const otherReports: string[] = []
  let latestChild = 0
  for (const row of pending) {
    if (typeof row.child === 'number') {
      if (typeof row.parent_id !== 'string') {
        return empty
      }
      latestChild = Math.max(latestChild, row.child)
      waiting.add(row.parent_id)
    }
    if (
      row.type !== 'status' &&
      (row.dispatch_id || row.type === 'worker_done' || row.type === 'escalation')
    ) {
      if (typeof row.handoff_message_id !== 'string') {
        return empty
      }
      waiting.add(row.handoff_message_id)
    } else if (row.type !== 'status' || (row.dispatch_id && !row.handoff_message_id)) {
      continue
    }
    if (typeof row.id === 'string') {
      otherReports.push(row.id)
    }
  }
  // Any child sent since this handoff could have inherited an unrelated acting request.
  const ids = reported.flatMap(({ id, sequence }) =>
    typeof id === 'string' &&
    typeof sequence === 'number' &&
    sequence > latestChild &&
    !waiting.has(id)
      ? [id]
      : []
  )
  if (superseded) {
    const answered = new Set(superseded.filter((row) => row.answered === 1).map((row) => row.id))
    const old = new Set(superseded.filter((row) => row.old === 1).map((row) => row.id))
    return {
      ids: ids.filter((id) => !answered.has(id)),
      answered: ids.filter((id) => answered.has(id)),
      old: ids.filter((id) => old.has(id)),
      otherReports: []
    }
  }
  return { ids, otherReports }
}
