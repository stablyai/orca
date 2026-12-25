// How each bot request ended, as Orca saw it: answered by mail, posted where the asker asked, ended
// with no answer, or dropped unread. The first outcome stands, but for an answer, which may follow
// any; Orca tells the sender at most once, and passes on one answer.
import { ORCHESTRATION_UNBOUND_RUN_ID } from '../../../../../shared/orchestration/orchestration-rpc-contract'
import type { MessageRow } from '../orchestration-records'
import type { OrchestrationDb } from '../orchestration-db'
import { noteQuestionEdge } from '../messages/question-edges'
import { BOT_REQUEST_QUALIFIED_COLUMNS, type BotRequestRow } from './bot-request-store'

export const BOT_REQUEST_OUTCOMES = ['answered', 'posted', 'unanswered', 'dropped'] as const
export type BotRequestOutcome = (typeof BOT_REQUEST_OUTCOMES)[number]

export const BOT_REQUEST_OUTCOME_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS bot_request_outcomes (
  message_id  TEXT PRIMARY KEY,
  outcome     TEXT NOT NULL CHECK(outcome IN ('answered', 'posted', 'unanswered', 'dropped')),
  recorded_at TEXT NOT NULL DEFAULT (datetime('now')),
  -- When an answered handoff's work ended: a clean turn on it left nothing running. Unset while open.
  ended_at    TEXT
);
`

/** Records an outcome unless one stands; true when this one was recorded. */
export function recordBotRequestOutcome(
  this: OrchestrationDb,
  messageId: string,
  outcome: BotRequestOutcome
): boolean {
  const recorded =
    this.db
      .prepare('INSERT OR IGNORE INTO bot_request_outcomes (message_id, outcome) VALUES (?, ?)')
      .run(messageId, outcome).changes > 0
  settleAwaitedQuestion(this, messageId)
  return recorded
}

/** Any outcome ends what its asker may still be owed, so nothing decided later sends it again. */
function settleAwaitedQuestion(db: OrchestrationDb, messageId: string): void {
  const { changes } = db.db
    .prepare('UPDATE bot_requests SET awaiting = NULL WHERE message_id = ? AND awaiting = 1')
    .run(messageId)
  // A handoff never awaits: it holds its parent until its chat stops, not until its outcome.
  if (changes > 0) {
    noteQuestionEdge({ kind: 'settled', id: messageId })
  }
}

/** Records a bot's answer by mail: the first, or the one after its post in the thread (`posted`);
 *  a late one after Orca said it couldn't still stands. Null for a later reply, which still reaches
 *  the asker but leaves the outcome as it was. */
export function recordBotAnswer(
  this: OrchestrationDb,
  messageId: string,
  mailbox?: { to: string; runId?: string }
): { posted: boolean; supersededNotice?: true } | null {
  const before = this.getBotRequestOutcome(messageId)
  if (before === 'answered') {
    return null
  }
  this.db
    .prepare(
      `INSERT INTO bot_request_outcomes (message_id, outcome) VALUES (?, 'answered')
       ON CONFLICT(message_id) DO UPDATE SET outcome = 'answered'`
    )
    .run(messageId)
  settleAwaitedQuestion(this, messageId)
  if (mailbox && (before === 'unanswered' || before === 'dropped')) {
    const request = this.getMessageById(messageId)
    if (
      request &&
      retireBotRequestNotice(this, messageId, request.thread_id ?? messageId, {
        sender: request.to_handle,
        to: mailbox.to,
        runId: mailbox.runId
      })
    ) {
      return { posted: false, supersededNotice: true }
    }
  }
  return { posted: before === 'posted' }
}

export function getBotRequestOutcome(
  this: OrchestrationDb,
  messageId: string
): BotRequestOutcome | null {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the CHECK above pins outcome to BotRequestOutcome; the adapter exposes unknown.
  const row = this.db
    .prepare('SELECT outcome FROM bot_request_outcomes WHERE message_id = ?')
    .get(messageId) as { outcome: BotRequestOutcome } | undefined
  return row?.outcome ?? null
}

/** The outcome and, for an answered handoff whose work ended, when it ended. */
export function getBotRequestOutcomeEnd(
  this: OrchestrationDb,
  messageId: string
): { outcome: BotRequestOutcome; endedAt: string | null } | null {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the CHECK above pins outcome to BotRequestOutcome; ended_at is TEXT or NULL.
  const row = this.db
    .prepare('SELECT outcome, ended_at FROM bot_request_outcomes WHERE message_id = ?')
    .get(messageId) as { outcome: BotRequestOutcome; ended_at: string | null } | undefined
  return row ? { outcome: row.outcome, endedAt: row.ended_at } : null
}

/** An answered handoff's work ended: its turn ended with nothing running for it. The first end stands. */
export function recordBotHandoffEnded(this: OrchestrationDb, messageId: string): void {
  this.db
    .prepare(
      `UPDATE bot_request_outcomes SET ended_at = datetime('now')
       WHERE message_id = ? AND ended_at IS NULL AND outcome IN ('answered', 'posted')`
    )
    .run(messageId)
}

/** Requests to a bot that no one has read yet and that have no outcome, with their mail. */
export function listUnreadBotRequests(
  this: OrchestrationDb,
  toBotId: string
): { request: BotRequestRow; message: MessageRow }[] {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the join selects bot_requests columns, as BotRequestRow names them, and the message id.
  const rows = this.db
    .prepare(
      `SELECT ${BOT_REQUEST_QUALIFIED_COLUMNS} FROM bot_requests r INDEXED BY idx_bot_requests_to_bot
       JOIN messages m INDEXED BY idx_messages_unread_id ON m.id = r.message_id
       LEFT JOIN bot_request_outcomes o ON o.message_id = r.message_id
       WHERE r.to_bot_id = ? AND m.read = 0 AND o.message_id IS NULL`
    )
    .all(toBotId) as BotRequestRow[]
  return rows.flatMap((request) => {
    const message = this.getMessageById(request.message_id)
    return message ? [{ request, message }] : []
  })
}

/** Open handoffs to a bot with no outcome recorded yet (read or unread), with their mail. */
export function listOpenBotHandoffs(
  this: OrchestrationDb,
  toBotId: string
): { request: BotRequestRow; message: MessageRow }[] {
  // CROSS JOIN keeps open_bot_requests as the outer loop so settled history is never scanned.
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the join selects bot_requests columns, as BotRequestRow names them.
  const rows = this.db
    .prepare(
      `SELECT ${BOT_REQUEST_QUALIFIED_COLUMNS} FROM open_bot_requests obr
       CROSS JOIN bot_requests r ON r.message_id = obr.message_id
       LEFT JOIN bot_request_outcomes o ON o.message_id = r.message_id
       WHERE r.to_bot_id = ? AND r.purpose = 'handoff' AND o.message_id IS NULL`
    )
    .all(toBotId) as BotRequestRow[]
  return rows.flatMap((request) => {
    const message = this.getMessageById(request.message_id)
    return message ? [{ request, message }] : []
  })
}

/** True when an open outgoing question or non-group handoff from these chat handles answers `parentId`. */
export function hasOpenChildBotRequest(
  this: OrchestrationDb,
  input: {
    fromBotId: string
    fromHandles: readonly string[]
    parentId: string
  }
): boolean {
  if (input.fromHandles.length === 0) {
    return false
  }
  const placeholders = input.fromHandles.map(() => '?').join(', ')
  // CROSS JOIN forces lookup from open_bot_requests's (from_handle, message_id) PK instead of
  // scanning idx_bot_requests_pair across settled history. Group handoffs settle passively without
  // waking the sender, so they must not hold a parent open.
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: SELECT EXISTS(...) returns 0 or 1 as has_child.
  const row = this.db
    .prepare(
      `SELECT EXISTS(
         SELECT 1 FROM open_bot_requests obr
         CROSS JOIN bot_requests br ON br.message_id = obr.message_id
         LEFT JOIN bot_request_outcomes o ON o.message_id = br.message_id
         WHERE obr.from_handle IN (${placeholders})
           AND br.from_bot_id = ?
           AND br.purpose IN ('question', 'handoff')
           AND json_extract(br.record, '$.answersRequest') = ?
           AND NOT (br.purpose = 'handoff' AND json_extract(br.record, '$.group') IS NOT NULL)
           AND o.message_id IS NULL
       ) AS has_child`
    )
    .get(...input.fromHandles, input.fromBotId, input.parentId) as { has_child: number } | undefined
  return row?.has_child === 1
}

export type BotRequestOutcomeMethods = {
  recordBotRequestOutcome: typeof recordBotRequestOutcome
  recordBotAnswer: typeof recordBotAnswer
  getBotRequestOutcome: typeof getBotRequestOutcome
  getBotRequestOutcomeEnd: typeof getBotRequestOutcomeEnd
  recordBotHandoffEnded: typeof recordBotHandoffEnded
  listUnreadBotRequests: typeof listUnreadBotRequests
  listOpenBotHandoffs: typeof listOpenBotHandoffs
  hasOpenChildBotRequest: typeof hasOpenChildBotRequest
}

export function attachBotRequestOutcomes(ctor: { prototype: object }): void {
  Object.assign(ctor.prototype, {
    recordBotRequestOutcome,
    recordBotAnswer,
    getBotRequestOutcome,
    getBotRequestOutcomeEnd,
    recordBotHandoffEnded,
    listUnreadBotRequests,
    listOpenBotHandoffs,
    hasOpenChildBotRequest
  })
}

export function botRequestNoticePayload(requestId: string): string {
  return JSON.stringify({ botRequestNotice: requestId })
}

/** Only a notice the asker already read needs a correction. A later answer supersedes the marker. */
export function retireBotRequestNotice(
  db: OrchestrationDb,
  requestId: string,
  threadId: string,
  route: ({ sender: string } | { conversationId: string }) & { to: string; runId?: string }
): boolean {
  const notice = db.db
    .prepare(`SELECT m.id, m.read FROM messages m INDEXED BY idx_thread
    LEFT JOIN peer_mail_messages peer ON peer.message_id=m.id
    WHERE m.thread_id=? AND m.reply_to=? AND m.type='status' AND m.payload=?
      AND m.to_handle=? AND m.run_id=?
      AND peer.conversation_id IS ? AND (peer.conversation_id IS NOT NULL OR m.from_handle=?)
    ORDER BY m.rowid DESC LIMIT 1`)
    .get(
      threadId,
      requestId,
      botRequestNoticePayload(requestId),
      route.to,
      route.runId ?? ORCHESTRATION_UNBOUND_RUN_ID,
      'conversationId' in route ? route.conversationId : null,
      'sender' in route ? route.sender : null
    )
  if (typeof notice?.id !== 'string') {
    return false
  }
  db.db.prepare('UPDATE messages SET payload=NULL WHERE id=?').run(notice.id)
  db.markAsReadAndDelivered([notice.id], { kind: 'reply' })
  return notice.read === 1
}
