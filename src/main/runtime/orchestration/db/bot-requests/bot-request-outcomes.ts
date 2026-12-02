// How each bot request ended, as Orca saw it: answered by mail, posted where the asker asked, ended
// with no answer, or dropped unread. The first outcome stands, but for an answer, which may follow
// any; Orca tells the sender at most once, and passes on one answer.
import type { MessageRow } from '../orchestration-records'
import type { OrchestrationDb } from '../orchestration-db'
import type { BotRequestRow } from './bot-request-store'
import { noteQuestionEdge } from '../messages/question-edges'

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

/** Any outcome ends what its asker may still be owed and releases open-hold markers. */
function settleAwaitedQuestion(db: OrchestrationDb, messageId: string): void {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: awaiting/open_sequence are INTEGER|NULL and open_from_session/open_handoff_to_bot are TEXT|NULL per schema.
  const row = db.db
    .prepare(
      'SELECT awaiting, open_from_session, open_sequence, open_handoff_to_bot FROM bot_requests WHERE message_id = ?'
    )
    .get(messageId) as
    | {
        awaiting: number | null
        open_from_session: string | null
        open_sequence: number | null
        open_handoff_to_bot: string | null
      }
    | undefined
  if (
    !row ||
    (row.awaiting !== 1 && row.open_from_session === null && row.open_handoff_to_bot === null)
  ) {
    return
  }
  db.db
    .prepare(
      'UPDATE bot_requests SET awaiting = NULL, open_from_session = NULL, open_sequence = NULL, open_handoff_to_bot = NULL WHERE message_id = ?'
    )
    .run(messageId)
  if (row.open_from_session) {
    noteQuestionEdge({
      kind: 'bot-request-settled',
      sessionId: row.open_from_session,
      sequence: row.open_sequence
    })
  }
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

/** Read handoffs to a bot (optionally narrowed to one taker key) with no outcome; indexed directly. */
export function listOpenReadBotHandoffs(
  this: OrchestrationDb,
  toBotId: string,
  takenBy?: string
): { request: BotRequestRow; message: MessageRow }[] {
  const byTaker = takenBy !== undefined
  const whereTaker = byTaker ? ' AND r.taken_by = ?2' : ''
  const args = byTaker ? [toBotId, takenBy] : [toBotId]
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: selects BotRequestRow columns plus optional message/settled probes.
  const rows = this.db
    .prepare(
      `SELECT r.*, m.id AS _msg_id, o.message_id AS _settled
         FROM bot_requests r INDEXED BY idx_bot_requests_open_handoff_to_bot
         LEFT JOIN messages m ON m.id = r.message_id
         LEFT JOIN bot_request_outcomes o ON o.message_id = r.message_id
        WHERE r.open_handoff_to_bot = ?1${whereTaker}
          AND (m.id IS NULL OR m.read = 1)`
    )
    .all(...args) as (BotRequestRow & { _msg_id: string | null; _settled: string | null })[]
  let sawStale = false
  const open: { request: BotRequestRow; message: MessageRow }[] = []
  for (const { _msg_id, _settled, ...request } of rows) {
    if (_settled !== null || _msg_id === null) {
      sawStale = true
      continue
    }
    const message = this.getMessageById(request.message_id)
    if (message) {
      open.push({ request, message })
    }
  }
  if (sawStale) {
    this.db
      .prepare(
        `UPDATE bot_requests INDEXED BY idx_bot_requests_open_handoff_to_bot
            SET open_handoff_to_bot = NULL
          WHERE open_handoff_to_bot = ?1${byTaker ? ' AND taken_by = ?2' : ''}
            AND (
              EXISTS (SELECT 1 FROM bot_request_outcomes o WHERE o.message_id = bot_requests.message_id)
              OR NOT EXISTS (SELECT 1 FROM messages m WHERE m.id = bot_requests.message_id)
            )`
      )
      .run(...args)
  }
  return open
}

export type BotRequestOutcomeMethods = {
  recordBotRequestOutcome: typeof recordBotRequestOutcome
  recordBotAnswer: typeof recordBotAnswer
  getBotRequestOutcome: typeof getBotRequestOutcome
  listUnreadBotRequests: typeof listUnreadBotRequests
  listOpenReadBotHandoffs: typeof listOpenReadBotHandoffs
}

export function attachBotRequestOutcomes(ctor: { prototype: object }): void {
  Object.assign(ctor.prototype, {
    recordBotRequestOutcome,
    recordBotAnswer,
    getBotRequestOutcome,
    listUnreadBotRequests,
    listOpenReadBotHandoffs
  })
}
