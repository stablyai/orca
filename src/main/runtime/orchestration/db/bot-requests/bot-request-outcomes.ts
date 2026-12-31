// How each bot request ended, as Orca saw it: answered by mail, posted where the asker asked, ended
// with no answer, or dropped unread. The first outcome stands, but for an answer, which may follow
// any; Orca tells the sender at most once, and passes on one answer.
import type Database from '../../../../sqlite/sync-database'
import { ORCHESTRATION_UNBOUND_RUN_ID } from '#shared/orchestration/orchestration-rpc-contract'
import type { MessageRow } from '../orchestration-records'
import type { OrchestrationDb } from '../orchestration-db'
import { noteQuestionEdge } from '../messages/question-edges'
import { BOT_REQUEST_QUALIFIED_COLUMNS, type BotRequestRow } from './bot-request-store'

const BOT_REQUEST_OUTCOMES = ['answered', 'posted', 'unanswered', 'dropped'] as const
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

export class BotRequestOutcomeStore {
  constructor(
    private readonly db: Database.Database,
    private readonly orchestration: OrchestrationDb
  ) {}

  /** Records an outcome unless one stands; true when this one was recorded. */
  recordBotRequestOutcome(messageId: string, outcome: BotRequestOutcome): boolean {
    const recorded =
      this.db
        .prepare('INSERT OR IGNORE INTO bot_request_outcomes (message_id, outcome) VALUES (?, ?)')
        .run(messageId, outcome).changes > 0
    this.settleAwaitedQuestion(messageId)
    return recorded
  }

  /** Any outcome ends what its asker may still be owed, so nothing decided later sends it again. */
  private settleAwaitedQuestion(messageId: string): void {
    const { changes } = this.db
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
  recordBotAnswer(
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
    this.settleAwaitedQuestion(messageId)
    if (mailbox && (before === 'unanswered' || before === 'dropped')) {
      const request = this.orchestration.inbox.getMessageById(messageId)
      if (
        request &&
        retireBotRequestNotice(this.orchestration, messageId, request.thread_id ?? messageId, {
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

  getBotRequestOutcome(messageId: string): BotRequestOutcome | null {
    return this.getBotRequestOutcomeEnd(messageId)?.outcome ?? null
  }

  listHeldBotHandoffs(only?: string) {
    const rows = this.db
      .prepare(`SELECT DISTINCT json_extract(r.record,'$.limitSession') AS chat,
    json_extract(r.record,'$.limitTurn') AS turn FROM open_bot_requests o
    CROSS JOIN bot_requests r ON r.message_id=o.message_id
    WHERE r.purpose='handoff' AND turn IS NOT NULL AND (?1 IS NULL OR chat=?1)`)
      .all(only ?? null)
    return rows.map((row) => ({ chat: String(row.chat), turn: String(row.turn) }))
  }

  saveHandoffLimit(ids: readonly string[], sessionId: string, turnId: string) {
    this.saveHandoffRecord(ids, "'$.limitSession', ?, '$.limitTurn', ?", sessionId, turnId)
  }

  /** A turn read these handoffs but another worker was still running, so it could not settle them yet. */
  markHandoffSkipped(ids: readonly string[], sessionId: string) {
    this.saveHandoffRecord(ids, "'$.skippedSession', ?", sessionId)
  }

  private saveHandoffRecord(
    ids: readonly string[],
    fields: string,
    ...values: (string | null)[]
  ): void {
    this.db
      .prepare(`UPDATE bot_requests SET record=json_set(record, ${fields})
        WHERE message_id IN (SELECT value FROM json_each(?))`)
      .run(...values, JSON.stringify(ids))
  }

  /** The outcome and, for an answered handoff whose work ended, when it ended. */
  getBotRequestOutcomeEnd(
    messageId: string
  ): { outcome: BotRequestOutcome; endedAt: string | null } | null {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the CHECK above pins outcome to BotRequestOutcome; ended_at is TEXT or NULL.
    const row = this.db
      .prepare('SELECT outcome, ended_at FROM bot_request_outcomes WHERE message_id = ?')
      .get(messageId) as { outcome: BotRequestOutcome; ended_at: string | null } | undefined
    return row ? { outcome: row.outcome, endedAt: row.ended_at } : null
  }

  /** An answered handoff's work ended: its turn ended with nothing running for it. The first end stands. */
  recordBotHandoffEnded(messageId: string): void {
    this.db
      .prepare(
        `UPDATE bot_request_outcomes SET ended_at = datetime('now')
       WHERE message_id = ? AND ended_at IS NULL AND outcome IN ('answered', 'posted')`
      )
      .run(messageId)
  }

  private requestsWithMail(sql: string, toBotId: string) {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: both joins select the qualified bot request columns.
    const rows = this.db.prepare(sql).all(toBotId) as BotRequestRow[]
    return rows.flatMap((request) => {
      const message = this.orchestration.inbox.getMessageById(request.message_id)
      return message ? [{ request, message }] : []
    })
  }

  /** Requests to a bot that no one has read yet and that have no outcome, with their mail. */
  listUnreadBotRequests(toBotId: string): { request: BotRequestRow; message: MessageRow }[] {
    return this.requestsWithMail(
      `SELECT ${BOT_REQUEST_QUALIFIED_COLUMNS} FROM bot_requests r INDEXED BY idx_bot_requests_to_bot
       JOIN messages m INDEXED BY idx_messages_unread_id ON m.id = r.message_id
       LEFT JOIN bot_request_outcomes o ON o.message_id = r.message_id
       WHERE r.to_bot_id = ? AND m.read = 0 AND o.message_id IS NULL`,
      toBotId
    )
  }

  /** Read open handoffs to a bot that an earlier turn skipped while another worker was still running. */
  listSkippedOpenHandoffs(toBotId: string): { request: BotRequestRow; message: MessageRow }[] {
    return this.requestsWithMail(
      `SELECT ${BOT_REQUEST_QUALIFIED_COLUMNS} FROM open_bot_requests obr
       CROSS JOIN bot_requests r ON r.message_id = obr.message_id
       LEFT JOIN bot_request_outcomes o ON o.message_id = r.message_id
       WHERE r.to_bot_id = ? AND r.purpose = 'handoff' AND o.message_id IS NULL
         AND json_extract(r.record, '$.skippedSession') IS NOT NULL`,
      toBotId
    )
  }

  /** Read open non-group chain children a bot sent whose parent request already ended, and whose
   *  recipient chat is not working. Nothing else reads them again, so their sender's next clean turn
   *  end settles them. */
  listEndedChainChildren(fromBotId: string): { request: BotRequestRow; message: MessageRow }[] {
    return this.requestsWithMail(
      `SELECT ${BOT_REQUEST_QUALIFIED_COLUMNS} FROM open_bot_requests obr
       CROSS JOIN bot_requests r ON r.message_id = obr.message_id
       CROSS JOIN messages m ON m.id = r.message_id
       LEFT JOIN bot_request_outcomes o ON o.message_id = r.message_id
       JOIN bot_request_outcomes po ON po.message_id = json_extract(r.record, '$.answersRequest')
       WHERE r.from_bot_id = ? AND r.purpose = 'handoff' AND o.message_id IS NULL
         AND m.read = 1
         AND json_extract(r.record, '$.answersRequest') IS NOT NULL
         AND json_extract(r.record, '$.group') IS NULL
         AND NOT EXISTS (SELECT 1 FROM dispatch_contexts d
           WHERE d.creator_orca_session_id IN (
             CASE WHEN m.to_handle LIKE 'orca_session_id:%' THEN substr(m.to_handle, 16) ELSE m.to_handle END
           ) AND d.status IN ('pending', 'dispatched'))`,
      fromBotId
    )
  }

  /** Open handoffs to a bot with no outcome recorded yet (read or unread), with their mail. */
  listOpenBotHandoffs(toBotId: string): { request: BotRequestRow; message: MessageRow }[] {
    // CROSS JOIN keeps open_bot_requests as the outer loop so settled history is never scanned.
    return this.requestsWithMail(
      `SELECT ${BOT_REQUEST_QUALIFIED_COLUMNS} FROM open_bot_requests obr
       CROSS JOIN bot_requests r ON r.message_id = obr.message_id
       LEFT JOIN bot_request_outcomes o ON o.message_id = r.message_id
       WHERE r.to_bot_id = ? AND r.purpose = 'handoff' AND o.message_id IS NULL`,
      toBotId
    )
  }

  /** True when an open outgoing question or non-group handoff from these chat handles answers `parentId`. */
  hasOpenChildBotRequest(input: {
    fromBotId: string
    fromHandles: readonly string[]
    parentId: string
  }): boolean {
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
      .get(...input.fromHandles, input.fromBotId, input.parentId) as
      | { has_child: number }
      | undefined
    return row?.has_child === 1
  }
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
    WHERE m.thread_id=? AND m.reply_to=? AND m.type='status'
      AND CASE WHEN json_valid(m.payload) THEN json_extract(m.payload, '$.botRequestNotice') END=?
      AND m.to_handle=? AND m.run_id=?
      AND peer.conversation_id IS ? AND (peer.conversation_id IS NOT NULL OR m.from_handle=?)
    ORDER BY m.rowid DESC LIMIT 1`)
    .get(
      threadId,
      requestId,
      requestId,
      route.to,
      route.runId ?? ORCHESTRATION_UNBOUND_RUN_ID,
      'conversationId' in route ? route.conversationId : null,
      'sender' in route ? route.sender : null
    )
  if (typeof notice?.id !== 'string') {
    return false
  }
  // It stays the request's, for the turn it may have opened.
  const retired = `UPDATE messages SET payload=NULLIF(json_remove(payload, '$.botRequestNotice'), '{}') WHERE id=?`
  db.db.prepare(retired).run(notice.id)
  db.inbox.markAsReadAndDelivered([notice.id], { kind: 'reply' })
  return notice.read === 1
}
