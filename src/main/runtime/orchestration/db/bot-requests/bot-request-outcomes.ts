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

/** Any outcome ends what its asker may still be owed and removes its active open-hold row. */
function settleAwaitedQuestion(db: OrchestrationDb, messageId: string): void {
  db.db
    .prepare('UPDATE bot_requests SET awaiting = NULL WHERE message_id = ? AND awaiting = 1')
    .run(messageId)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: from_session is TEXT|NULL, open_sequence INTEGER|NULL.
  const hold = db.db
    .prepare('SELECT from_session, open_sequence FROM bot_request_open_holds WHERE message_id = ?')
    .get(messageId) as { from_session: string | null; open_sequence: number | null } | undefined
  if (!hold) {
    return
  }
  db.db.prepare('DELETE FROM bot_request_open_holds WHERE message_id = ?').run(messageId)
  if (hold.from_session) {
    noteQuestionEdge({
      kind: 'bot-request-settled',
      sessionId: hold.from_session,
      sequence: hold.open_sequence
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

/** Requests to a bot that no one has read yet and that have no outcome, with their mail.
 *  When `toHandles` is given, seeks `idx_inbox` directly instead of scanning `bot_requests`. */
export function listUnreadBotRequests(
  this: OrchestrationDb,
  toBotId: string,
  toHandles?: readonly string[]
): { request: BotRequestRow; message: MessageRow }[] {
  if (toHandles && toHandles.length === 0) {
    return []
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: selects bot_requests columns matching BotRequestRow.
  const rows = toHandles
    ? (this.db
        .prepare(
          `SELECT r.*
             FROM messages m INDEXED BY idx_inbox
             JOIN bot_requests r ON r.message_id = m.id
             LEFT JOIN bot_request_outcomes o ON o.message_id = r.message_id
            WHERE m.to_handle IN (${toHandles.map(() => '?').join(',')})
              AND m.read = 0
              AND r.to_bot_id = ?
              AND o.message_id IS NULL`
        )
        .all(...toHandles, toBotId) as BotRequestRow[])
    : (this.db
        .prepare(
          `SELECT r.* FROM bot_requests r
           JOIN messages m ON m.id = r.message_id
           LEFT JOIN bot_request_outcomes o ON o.message_id = r.message_id
           WHERE r.to_bot_id = ? AND m.read = 0 AND o.message_id IS NULL`
        )
        .all(toBotId) as BotRequestRow[])
  return rows.flatMap((request) => {
    const message = this.getMessageById(request.message_id)
    return message ? [{ request, message }] : []
  })
}

type OpenReadHandoffRow = {
  message_id: string
  handoff_taken_by: string | null
  _msg_id: string | null
  _settled: string | null
}

function queryOpenReadHandoffs(
  db: OrchestrationDb,
  index: 'idx_bot_request_open_holds_handoff_taker' | 'idx_bot_request_open_holds_handoff_bot',
  column: 'handoff_taken_by' | 'handoff_to_bot',
  key: string
): OpenReadHandoffRow[] {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: selects fixed hold columns plus message/outcome existence probes.
  const rows = db.db
    .prepare(
      `SELECT h.message_id, h.handoff_taken_by, m.id AS _msg_id, o.message_id AS _settled
         FROM bot_request_open_holds h INDEXED BY ${index}
         LEFT JOIN messages m ON m.id = h.message_id
         LEFT JOIN bot_request_outcomes o ON o.message_id = h.message_id
        WHERE h.${column} = ?1
          AND (m.id IS NULL OR m.read = 1)`
    )
    .all(key) as OpenReadHandoffRow[]
  if (rows.some((row) => row._settled !== null || row._msg_id === null)) {
    db.db
      .prepare(
        `DELETE FROM bot_request_open_holds INDEXED BY ${index}
          WHERE ${column} = ?1
            AND (
              EXISTS (SELECT 1 FROM bot_request_outcomes o WHERE o.message_id = bot_request_open_holds.message_id)
              OR NOT EXISTS (SELECT 1 FROM messages m WHERE m.id = bot_request_open_holds.message_id)
            )`
      )
      .run(key)
  }
  return rows.filter((row) => row._settled === null && row._msg_id !== null)
}

/** Read handoffs with no outcome: by taker key for chat teardown (survives cross-bot Run rebinding),
 *  or by admission bot + optional taker keys for whole-bot teardown. */
export function listOpenReadBotHandoffs(
  this: OrchestrationDb,
  toBotId: string,
  takenBy?: string,
  extraTakerKeys?: readonly string[]
): { request: BotRequestRow; message: MessageRow; takenBy: string | null }[] {
  const candidates =
    takenBy !== undefined
      ? queryOpenReadHandoffs(
          this,
          'idx_bot_request_open_holds_handoff_taker',
          'handoff_taken_by',
          takenBy
        )
      : [
          ...queryOpenReadHandoffs(
            this,
            'idx_bot_request_open_holds_handoff_bot',
            'handoff_to_bot',
            toBotId
          ),
          ...(extraTakerKeys ?? []).flatMap((key) =>
            queryOpenReadHandoffs(
              this,
              'idx_bot_request_open_holds_handoff_taker',
              'handoff_taken_by',
              key
            )
          )
        ]
  const seen = new Set<string>()
  const open: { request: BotRequestRow; message: MessageRow; takenBy: string | null }[] = []
  for (const row of candidates) {
    if (seen.has(row.message_id)) {
      continue
    }
    seen.add(row.message_id)
    const request = this.getBotRequest(row.message_id)
    const message = request ? this.getMessageById(row.message_id) : undefined
    if (request && message) {
      open.push({ request, message, takenBy: row.handoff_taken_by })
    }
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
