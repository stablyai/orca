import { ORCA_SESSION_ADDRESS_PREFIX } from '#shared/agent-session/identity/orca-session-address-prefix'
import { REMOTE_DISPATCH_SETTLED_SQL } from '../questions/question-states-read'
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
// keeps its history, but no longer holds work here, nor does an attempt settled here (its later
// stop proof wakes no one) or a start that never left this Orca. Include inherited Runs as well.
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
         AND rd.task_settled_here = 0 AND ${REMOTE_DISPATCH_SETTLED_SQL} IS NOT TRUE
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

const sessionsOf = (handles: readonly string[]) =>
  JSON.stringify(handles.map((handle) => handle.slice(ORCA_SESSION_ADDRESS_PREFIX.length)))

export function readRemoteWorkPending(
  db: OrchestrationDbConnection,
  { handles }: { handles: string[] }
): boolean {
  return remoteWorkPending(db, sessionsOf(handles))
}

type ChatScope = { botId: string; chat: string; sessions: string }

/** The handoffs whose current attempt one of these reports ended with success. */
function readReportedHandoffs(
  db: OrchestrationDbConnection,
  { botId, chat, sessions, reports }: ChatScope & { reports: string[] }
) {
  return db.db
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
    .all(sessions, JSON.stringify(reports), botId, chat)
}

// Look for sibling workers, including inherited Runs, and any replies still on the way.
// Leave deliverable status requests visible: a new request stops follow-up mail deferring this one.
// Exclude the ended turn's own mail while its send row is unretired. Without one, an unread message was only pointed at.
function readPendingWork(
  db: OrchestrationDbConnection,
  { botId, chat, sessions, own }: ChatScope & { own: readonly string[] }
) {
  return db.db
    .prepare(
      `${CHAT_MAILBOXES}
       SELECT CASE WHEN m.type <> 'status' OR (m.reply_to IS NULL AND m.thread_id IS NULL AND (
                     NOT EXISTS (SELECT 1 FROM bot_requests b WHERE b.message_id = m.id)
                     OR EXISTS (SELECT 1 FROM structured_mail_sends s WHERE s.message_id = m.id)))
                   THEN m.id END AS id, m.type, p.dispatch_id, d.handoff_message_id, child.sequence AS child,
              CASE WHEN json_valid(c.record) THEN json_extract(c.record, '$.answersRequest') END AS parent_id,
              EXISTS (SELECT 1 FROM structured_mail_sends s WHERE s.message_id = m.id) AS reserved
       FROM boxes box
       CROSS JOIN messages m INDEXED BY idx_messages_unread_current_inbox_type ON m.to_handle = box.value
       LEFT JOIN message_dispatch_provenance p ON p.message_id = m.id
       LEFT JOIN dispatch_contexts d ON d.id = p.dispatch_id
       LEFT JOIN bot_requests c ON c.message_id = COALESCE(m.reply_to, m.thread_id) AND c.from_bot_id = ?2
         AND c.purpose IN ('question', 'handoff')
       LEFT JOIN messages child ON child.id = c.message_id
       WHERE m.read = 0 AND m.delivery_contract = 'current_delivery'
         AND m.type IN ('worker_done', 'escalation', 'status', 'merge_ready', 'handoff', 'decision_gate', 'question')
         AND NOT (m.id IN (SELECT value FROM json_each(?4))
           AND EXISTS (SELECT 1 FROM structured_mail_sends s WHERE s.message_id = m.id))
       UNION ALL
       SELECT NULL, 'active', d.id, d.handoff_message_id, NULL, NULL, 0
       FROM json_each(?3) a
       CROSS JOIN dispatch_contexts d INDEXED BY idx_dispatch_active_creator_orca_session
         ON d.creator_orca_session_id = +a.value
       WHERE d.status IN ('pending', 'dispatched')
       UNION ALL
       SELECT NULL, 'active', d.id, d.handoff_message_id, NULL, NULL, 0
       FROM json_each(?3) a
       CROSS JOIN runs r ON r.coordinator_orca_session_id = +a.value
       CROSS JOIN dispatch_contexts d ON d.run_id = r.id
       WHERE d.status IN ('pending', 'dispatched')
         AND d.creator_orca_session_id IS NOT r.coordinator_orca_session_id
       UNION ALL
       SELECT NULL, 'child', NULL, NULL, child.sequence, json_extract(c.record, '$.answersRequest'), 0
       FROM json_each(?1) a
       CROSS JOIN open_bot_requests o ON o.from_handle = a.value
       CROSS JOIN bot_requests c ON c.message_id = o.message_id AND c.from_bot_id = ?2
       CROSS JOIN messages child ON child.id = c.message_id
       WHERE c.purpose <> 'handoff' OR json_extract(c.record, '$.group') IS NULL
       LIMIT ?5`
    )
    .all(chat, botId, sessions, JSON.stringify(own), ORCHESTRATION_DELIVERY_BATCH_LIMIT + 1)
}

/** What the chat's open work holds back; null when some of it can't be tied to a handoff. */
function pendingHandoffWork(pending: ReturnType<typeof readPendingWork>) {
  const waiting = new Set<string>()
  const otherReports: string[] = []
  let hasInFlightOther = false
  let latestChild = 0
  for (const row of pending) {
    if (typeof row.child === 'number') {
      if (typeof row.parent_id !== 'string') {
        return null
      }
      latestChild = Math.max(latestChild, row.child)
      waiting.add(row.parent_id)
    }
    if (
      row.type !== 'status' &&
      (row.dispatch_id || row.type === 'worker_done' || row.type === 'escalation')
    ) {
      if (typeof row.handoff_message_id !== 'string') {
        return null
      }
      waiting.add(row.handoff_message_id)
    } else if (row.type !== 'status' || (row.dispatch_id && !row.handoff_message_id)) {
      continue
    }
    if (typeof row.id === 'string') {
      otherReports.push(row.id)
      if (row.type !== 'status' || row.reserved === 1) {
        hasInFlightOther = true
      }
    }
  }
  return { waiting, otherReports, hasInFlightOther, latestChild }
}

/** Another request or a person's turn can displace the handoff a worker was started on.
 *  With worker mail, an accepted report of the current attempt recovers its linked handoff even while
 *  other linked work runs here; once the chat itself is idle, any other read handoffs recover too.
 *  Pending paired-server work holds both: it names no handoff. */
export function readWorkerHandoffs(
  db: OrchestrationDbConnection,
  {
    botId,
    handles,
    reports,
    idle,
    own = []
  }: { botId: string; handles: string[]; reports: string[]; idle: boolean; own?: readonly string[] }
): { ids: string[]; answered?: string[]; old?: string[]; otherReports: string[] } | null {
  if (!handles.every((handle) => handle.startsWith(ORCA_SESSION_ADDRESS_PREFIX))) {
    return null
  }
  const chat = JSON.stringify(handles)
  const sessions = sessionsOf(handles)
  const reported =
    reports.length === 0 ? [] : readReportedHandoffs(db, { botId, chat, sessions, reports })
  let chatRows: ReturnType<typeof readChatHandoffs> | undefined
  if (reported.length === 0) {
    if (!idle) {
      return null
    }
    chatRows = readChatHandoffs(db, chat, botId, sessions)
    if (chatRows.length === 0) {
      return null
    }
  }
  if (remoteWorkPending(db, sessions)) {
    return null
  }

  const pending = readPendingWork(db, { botId, chat, sessions, own })
  if (pending.length > ORCHESTRATION_DELIVERY_BATCH_LIMIT) {
    return null
  }
  const hasActive = pending.some((row) => row.type === 'active')
  // With no report tying the turn to one worker, wait for the whole chat to be idle.
  if (reported.length === 0 && hasActive) {
    return null
  }
  const work = pendingHandoffWork(pending)
  if (!work) {
    return null
  }
  const { waiting, otherReports, hasInFlightOther, latestChild } = work
  const ownSet = new Set(own)
  // Any child sent since this handoff could have inherited an unrelated acting request.
  const eligible = (rows: readonly Record<string, unknown>[]) =>
    rows.flatMap(({ id, sequence }) =>
      typeof id === 'string' &&
      typeof sequence === 'number' &&
      sequence > latestChild &&
      !waiting.has(id) &&
      !ownSet.has(id)
        ? [id]
        : []
    )
  const reportedIds = eligible(reported)
  const canRecoverIdle = idle && !hasActive && !(reportedIds.length > 0 && hasInFlightOther)
  if (!canRecoverIdle) {
    return reportedIds.length > 0 ? { ids: reportedIds, otherReports } : null
  }
  const idleRows = chatRows ?? readChatHandoffs(db, chat, botId, sessions)
  const reportedSet = new Set(reportedIds)
  const idleIds = eligible(idleRows).filter((id) => !reportedSet.has(id))
  if (idleIds.length === 0) {
    return reportedIds.length > 0 ? { ids: reportedIds, otherReports } : null
  }
  const answered = new Set(idleRows.filter((row) => row.answered === 1).map((row) => row.id))
  const old = new Set(idleRows.filter((row) => row.old === 1).map((row) => row.id))
  const supersededUnanswered = idleIds.filter((id) => !answered.has(id))
  return {
    ids: [...reportedIds, ...supersededUnanswered],
    answered: idleIds.filter((id) => answered.has(id)),
    old: supersededUnanswered.filter((id) => old.has(id)),
    otherReports: []
  }
}
