// Open local outgoing bot-request holds: O(log N) lookup by sender session + sequence, turn-shared
// unread-reply check, and startup repair using only partial indexes.
import { isOrcaSessionId } from '../../../../../shared/agent-session/identity/orca-session-address'
import { createChatOrcaSessionIdResolver } from '../../addressing/session-lineage/canonical-orca-session-id'
import type { OrchestrationDb } from '../orchestration-db'
import type { MessageRow } from '../orchestration-records'

/** Highest message sequence of an open local outgoing handoff/question from `sessionId`, or null. */
export function latestOpenOutgoingLocalBotRequestSequence(
  this: OrchestrationDb,
  sessionId: string
): number | null {
  const root = createChatOrcaSessionIdResolver()(sessionId)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: open_sequence is INTEGER|NULL per schema.
  const row = this.db
    .prepare(
      `SELECT r.open_sequence AS seq
         FROM bot_requests r INDEXED BY idx_bot_requests_open_from_session
         CROSS JOIN messages m ON m.id = r.message_id
         LEFT JOIN bot_request_outcomes o ON o.message_id = r.message_id
        WHERE r.open_from_session = ?1
          AND o.message_id IS NULL
        ORDER BY r.open_sequence DESC
        LIMIT 1`
    )
    .get(root) as { seq: number | null } | undefined
  return typeof row?.seq === 'number' ? row.seq : null
}

/** Mailboxes where a chat session receives replies: its current/root session address and bound Runs. */
function sessionMailboxHandles(db: OrchestrationDb, sessionId: string, root: string): string[] {
  const ids = [...new Set([sessionId, root])]
  const runs = ids.flatMap((id) =>
    isOrcaSessionId(id)
      ? db
          .runsBoundToCoordinator({ orcaSessionId: id, paneKey: null, terminalHandle: null })
          .map((run) => `run:${run.id}`)
      : []
  )
  return [...ids.map((id) => `orca_session_id:${id}`), ...runs]
}

/** Highest outgoing local child request sequence holding any parent in `[minAfterSequence, maxAfterSequence]`,
 *  checking both open requests and unread replies/notices once per turn. */
export function latestOutgoingLocalBotRequestHoldSequence(
  this: OrchestrationDb,
  sessionId: string,
  minAfterSequence: number,
  maxAfterSequence = minAfterSequence
): number | null {
  const openSeq = this.latestOpenOutgoingLocalBotRequestSequence(sessionId)
  if (openSeq !== null && openSeq > maxAfterSequence) {
    return openSeq
  }
  const root = createChatOrcaSessionIdResolver()(sessionId)
  const handles = sessionMailboxHandles(this, sessionId, root)
  const placeholders = handles.map(() => '?').join(',')
  const floor = openSeq !== null ? Math.max(minAfterSequence, openSeq) : minAfterSequence
  // Each unread status resolves the answered request by PK (payload requestId, else thread_id).
  const stmt = this.db.prepare(
    `SELECT MAX(req.sequence) AS seq
       FROM messages m INDEXED BY idx_messages_unread_current_inbox
       CROSS JOIN messages req ON req.id = COALESCE(
         CASE
           WHEN json_valid(m.payload) THEN COALESCE(
             json_extract(m.payload, '$.requestId'),
             json_extract(m.payload, '$.botRequestNotice.requestId')
           )
         END,
         m.thread_id
       )
       CROSS JOIN bot_requests br ON br.message_id = req.id
      WHERE m.to_handle = ?
        AND m.read = 0
        AND m.delivery_contract = 'current_delivery'
        AND m.sequence > ?
        AND m.type = 'status'
        AND req.from_handle IN (${placeholders})
        AND req.sequence > ?
        AND br.purpose IN ('handoff', 'question')`
  )
  let best = openSeq
  for (const handle of handles) {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: MAX(req.sequence) is INTEGER|NULL.
    const row = stmt.get(handle, floor, ...handles, floor) as { seq: number | null } | undefined
    if (typeof row?.seq === 'number' && (best === null || row.seq > best)) {
      best = row.seq
    }
  }
  return best
}

/** Whether `sessionId` has an open local outgoing handoff/question sent after `afterSequence`,
 *  or (when `includeUnreadReply`) an unread reply/notice from one already waiting in its mailboxes. */
export function hasOpenOutgoingLocalBotRequest(
  this: OrchestrationDb,
  sessionId: string,
  afterSequence: number,
  includeUnreadReply = false
): boolean {
  const holdSeq = includeUnreadReply
    ? this.latestOutgoingLocalBotRequestHoldSequence(sessionId, afterSequence)
    : this.latestOpenOutgoingLocalBotRequestSequence(sessionId)
  return holdSeq !== null && holdSeq > afterSequence
}

/** Open handoffs not held by any newer local child bot request or unread reply (computed once per turn). */
export function unheldBotRequestMessages(
  db: OrchestrationDb,
  sessionId: string,
  openIds: readonly string[]
): MessageRow[] {
  const openMessages = openIds.flatMap((id) => {
    const message = db.getMessageById(id)
    return message ? [message] : []
  })
  if (openMessages.length === 0) {
    return []
  }
  let minSeq = openMessages[0]!.sequence
  let maxSeq = minSeq
  for (const message of openMessages) {
    if (message.sequence < minSeq) {
      minSeq = message.sequence
    }
    if (message.sequence > maxSeq) {
      maxSeq = message.sequence
    }
  }
  const holdSeq = db.latestOutgoingLocalBotRequestHoldSequence(sessionId, minSeq, maxSeq)
  return holdSeq === null ? openMessages : openMessages.filter((m) => m.sequence >= holdSeq)
}

/** Matches destinations belonging to `onlyTo` (its session address or currently/just-retired Runs). */
export function buildDropTargetMatcher(
  db: OrchestrationDb,
  onlyTo: string | undefined,
  retiredRunHandles: readonly string[] = []
): (toHandle: string) => boolean {
  if (!onlyTo) {
    return () => true
  }
  const runHandles = new Set(retiredRunHandles)
  if (isOrcaSessionId(onlyTo)) {
    for (const run of db.runsBoundToCoordinator({
      orcaSessionId: onlyTo,
      paneKey: null,
      terminalHandle: null
    })) {
      runHandles.add(`run:${run.id}`)
    }
  }
  return (toHandle) => toHandle.endsWith(onlyTo) || runHandles.has(toHandle)
}

/** Drops open-hold markers owned by a deleted or replaced chat session. */
export function clearOpenBotRequestsFromSession(this: OrchestrationDb, sessionId: string): void {
  const root = createChatOrcaSessionIdResolver()(sessionId)
  this.db
    .prepare(
      `UPDATE bot_requests
          SET open_from_session = NULL, open_sequence = NULL
        WHERE open_from_session IN (?, ?)`
    )
    .run(sessionId, root)
}

/** Drops open-hold markers owned by a deleted bot across all of its chats. */
export function clearOpenBotRequestsFromBot(this: OrchestrationDb, botId: string): void {
  this.db
    .prepare(
      `UPDATE bot_requests
          SET open_from_session = NULL, open_sequence = NULL
        WHERE open_from_session IS NOT NULL AND from_bot_id = ?`
    )
    .run(botId)
}

/** Runs once on open: clears stale markers left by downgraded builds or deleted mail, and
 *  backfills open awaiting questions written by downgraded builds using only tiny partial indexes. */
export function repairOpenBotRequestHolds(db: OrchestrationDb): void {
  if (!db.hasColumn('bot_requests', 'open_handoff_to_bot')) {
    return
  }
  db.db.exec(`
    UPDATE bot_requests
       SET open_from_session = NULL, open_sequence = NULL
     WHERE open_from_session IS NOT NULL
       AND (
         EXISTS (SELECT 1 FROM bot_request_outcomes o WHERE o.message_id = bot_requests.message_id)
         OR NOT EXISTS (SELECT 1 FROM messages m WHERE m.id = bot_requests.message_id)
       );
    UPDATE bot_requests
       SET open_handoff_to_bot = NULL
     WHERE open_handoff_to_bot IS NOT NULL
       AND (
         EXISTS (SELECT 1 FROM bot_request_outcomes o WHERE o.message_id = bot_requests.message_id)
         OR NOT EXISTS (SELECT 1 FROM messages m WHERE m.id = bot_requests.message_id)
       );
    UPDATE bot_requests
       SET open_from_session = (
             SELECT substr(m.from_handle, 17) FROM messages m WHERE m.id = bot_requests.message_id
           ),
           open_sequence = (
             SELECT m.sequence FROM messages m WHERE m.id = bot_requests.message_id
           )
     WHERE message_id IN (
       SELECT r.message_id FROM bot_requests r INDEXED BY idx_bot_requests_awaiting
        WHERE r.awaiting = 1 AND r.open_from_session IS NULL
     )
       AND open_from_session IS NULL
       AND purpose IN ('handoff', 'question')
       AND NOT EXISTS (
         SELECT 1 FROM bot_request_outcomes o WHERE o.message_id = bot_requests.message_id
       )
       AND EXISTS (
         SELECT 1 FROM messages m
          WHERE m.id = bot_requests.message_id
            AND substr(m.from_handle, 1, 16) = 'orca_session_id:'
       )
       AND json_valid(record)
       AND json_extract(record, '$.fromWorker') IS NULL
       AND json_extract(record, '$.fromPairedComputer') IS NULL
       AND json_extract(record, '$.fromPairedServer') IS NULL;
  `)
}
