// How each bot request ended, as Orca saw it: answered by mail, posted where the asker asked, ended
// with no answer, or dropped unread. The first outcome stands, but for an answer, which may follow
// any; Orca tells the sender at most once, and passes on one answer.
import type { MessageRow } from '../orchestration-records'
import type { OrchestrationDb } from '../orchestration-db'
import type { BotRequestRow } from './bot-request-store'

export const BOT_REQUEST_OUTCOMES = ['answered', 'posted', 'unanswered', 'dropped'] as const
export type BotRequestOutcome = (typeof BOT_REQUEST_OUTCOMES)[number]

export const BOT_REQUEST_OUTCOME_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS bot_request_outcomes (
  message_id  TEXT PRIMARY KEY,
  outcome     TEXT NOT NULL CHECK(outcome IN ('answered', 'posted', 'unanswered', 'dropped')),
  recorded_at TEXT NOT NULL DEFAULT (datetime('now'))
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
  db.db
    .prepare('UPDATE bot_requests SET awaiting = NULL WHERE message_id = ? AND awaiting = 1')
    .run(messageId)
}

/** Records a bot's answer by mail: the first, or the one after its post in the thread (`posted`);
 *  a late one after Orca said it couldn't still stands. Null for a later reply, which still reaches
 *  the asker but leaves the outcome as it was. */
export function recordBotAnswer(
  this: OrchestrationDb,
  messageId: string
): { posted: boolean } | null {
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

/** Whether a handoff or question sent while answering `messageId` is still out: it has no outcome,
 *  or mail on its thread to its sender (the answer or notice its outcome sent) is still unread. Either
 *  wakes its sender again on `messageId`. A reservation whose mail was never stored is never out. */
export function hasOpenRequestAnswering(this: OrchestrationDb, messageId: string): boolean {
  return (
    this.db
      .prepare(
        `SELECT 1 FROM bot_requests r
         JOIN messages m ON m.id = r.message_id
         LEFT JOIN bot_request_outcomes o ON o.message_id = r.message_id
         WHERE json_extract(r.record, '$.answersRequest') = ? AND r.purpose IN ('handoff', 'question')
           AND (o.message_id IS NULL
             OR EXISTS (SELECT 1 FROM messages t WHERE t.thread_id = COALESCE(m.thread_id, m.id)
               AND t.to_handle = m.from_handle AND t.read = 0))
         LIMIT 1`
      )
      .get(messageId) !== undefined
  )
}

/** The requests that handoffs or questions this bot sent on `thread` (their own, or one they were
 *  sent on) were sent to answer: mail on that thread is their answer or notice. */
export function requestsHandedOnInThread(
  this: OrchestrationDb,
  fromBotId: string,
  thread: string
): string[] {
  return this.db
    .prepare(
      `SELECT DISTINCT json_extract(r.record, '$.answersRequest') AS parent
       FROM messages m JOIN bot_requests r ON r.message_id = m.id
       WHERE (m.id = ? OR m.thread_id = ?) AND r.from_bot_id = ?
         AND r.purpose IN ('handoff', 'question') AND parent IS NOT NULL`
    )
    .all(thread, thread, fromBotId)
    .flatMap((row) =>
      row && typeof row === 'object' && 'parent' in row && typeof row.parent === 'string'
        ? [row.parent]
        : []
    )
}

/** Requests to a bot that no one has read yet and that have no outcome, with their mail. */
export function listUnreadBotRequests(
  this: OrchestrationDb,
  toBotId: string
): { request: BotRequestRow; message: MessageRow }[] {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the join selects bot_requests columns, as BotRequestRow names them, and the message id.
  const rows = this.db
    .prepare(
      `SELECT r.* FROM bot_requests r
       JOIN messages m ON m.id = r.message_id
       LEFT JOIN bot_request_outcomes o ON o.message_id = r.message_id
       WHERE r.to_bot_id = ? AND m.read = 0 AND o.message_id IS NULL`
    )
    .all(toBotId) as BotRequestRow[]
  return rows.flatMap((request) => {
    const message = this.getMessageById(request.message_id)
    return message ? [{ request, message }] : []
  })
}

export type BotRequestOutcomeMethods = {
  recordBotRequestOutcome: typeof recordBotRequestOutcome
  recordBotAnswer: typeof recordBotAnswer
  getBotRequestOutcome: typeof getBotRequestOutcome
  listUnreadBotRequests: typeof listUnreadBotRequests
  hasOpenRequestAnswering: typeof hasOpenRequestAnswering
  requestsHandedOnInThread: typeof requestsHandedOnInThread
}

export function attachBotRequestOutcomes(ctor: { prototype: object }): void {
  Object.assign(ctor.prototype, {
    recordBotRequestOutcome,
    recordBotAnswer,
    getBotRequestOutcome,
    listUnreadBotRequests,
    hasOpenRequestAnswering,
    requestsHandedOnInThread
  })
}
