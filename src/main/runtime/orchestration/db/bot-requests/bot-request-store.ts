// Mail one bot (or something acting for one) sent another, with the record Orca wrote for it: who asked,
// where, and for which original message. Its own table, made on every open like the removed-work
// record; changes to it are numbered migrations (migrate-v48).
import type Database from '../../../../sqlite/sync-database'
import type { MessageRow } from '../orchestration-records'
import type { MessageInsert } from '../messages/message-insert'
import { everyColumnOf } from '../row-column-lists'
import type { OrchestrationDb } from '../orchestration-db'
import type { BotRequestPurpose } from '../../../../bots/requests/bot-request-policy'

export const BOT_REQUEST_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS bot_requests (
  message_id  TEXT PRIMARY KEY,
  root_key    TEXT NOT NULL,
  from_bot_id TEXT,
  to_bot_id   TEXT NOT NULL,
  purpose     TEXT NOT NULL CHECK(purpose IN ('status', 'handoff', 'question')),
  depth       INTEGER NOT NULL,
  record      TEXT NOT NULL,
  created_at  TEXT NOT NULL DEFAULT (datetime('now')),
  send_key    TEXT
);
CREATE INDEX IF NOT EXISTS idx_bot_requests_pair
  ON bot_requests(from_bot_id, to_bot_id, created_at);
`

export type BotRequestRow = {
  message_id: string
  root_key: string
  from_bot_id: string | null
  to_bot_id: string
  purpose: BotRequestPurpose
  depth: number
  /** JSON the host wrote; see BotRequestRecord. */
  record: string
  created_at: string
  /** One send from one turn: its sender, target, purpose and text; null on rows before it. */
  send_key: string | null
}

export type BotRequestAdmission =
  | { kind: 'sent'; message: MessageRow }
  | { kind: 'duplicate'; messageId: string }

const SAVEPOINT = 'bot_request_admission'

type BotRequestInput = {
  rootKey: string
  /** The send's sender turn, target, purpose and text; absent for a send no turn names. */
  sendKey?: string
  fromBotId: string | null
  toBotId: string
  purpose: BotRequestPurpose
  depth: number
  record: string
  message: MessageInsert
  /** Commits with the stored request, before anyone is woken for it. */
  onAdmitted?: () => void
}

type AdmissionKey = Pick<BotRequestInput, 'sendKey' | 'purpose'>

type BotRequestReservation = Omit<BotRequestInput, 'message' | 'onAdmitted'> & {
  messageId: string
}

const BOT_REQUEST_COLUMNS = everyColumnOf<BotRequestRow>()([
  'message_id',
  'root_key',
  'from_bot_id',
  'to_bot_id',
  'purpose',
  'depth',
  'record',
  'created_at',
  'send_key'
])

export const BOT_REQUEST_QUALIFIED_COLUMNS = `${BOT_REQUEST_COLUMNS.split(', ')
  .map((column) => `r.${column}`)
  .join(', ')}, r.taken_by, r.awaiting`

export class BotRequestStore {
  constructor(
    private readonly db: Database.Database,
    private readonly orchestration: OrchestrationDb
  ) {}

  /**
   * Stores the mail and its request record together, or neither: the same send again while the first
   * is still open returns the first.
   */
  admitBotRequest(input: BotRequestInput): BotRequestAdmission {
    return this.withinAdmission(() => {
      const admission = this.admitWithin(input)
      if (admission.kind === 'sent') {
        input.onAdmitted?.()
      }
      return admission
    })
  }

  private withinAdmission<T>(write: () => T): T {
    this.db.exec(`SAVEPOINT ${SAVEPOINT}`)
    try {
      const result = write()
      this.db.exec(`RELEASE ${SAVEPOINT}`)
      return result
    } catch (error) {
      // An I/O error can end the whole transaction first; rolling back then would hide it.
      if (this.db.isTransaction) {
        this.db.exec(`ROLLBACK TO ${SAVEPOINT}`)
        this.db.exec(`RELEASE ${SAVEPOINT}`)
      }
      throw error
    }
  }

  /** Why this request can't reach this bot now: the same send is still open. A new request to a bot
   *  the chain already reached is no duplicate. */
  botRequestBlocked(input: AdmissionKey): Exclude<BotRequestAdmission, { kind: 'sent' }> | null {
    // Status holds no place: information sent twice is sent twice.
    if (input.sendKey && input.purpose !== 'status') {
      const earlier = this.firstMessageId(
        `SELECT r.message_id FROM bot_requests r
         LEFT JOIN bot_request_outcomes o ON o.message_id = r.message_id
         WHERE r.send_key = ? AND o.message_id IS NULL`,
        input.sendKey
      )
      if (earlier) {
        return { kind: 'duplicate', messageId: earlier }
      }
    }
    return null
  }

  private admitWithin(input: BotRequestInput): BotRequestAdmission {
    const blocked = this.botRequestBlocked(input)
    if (blocked) {
      return blocked
    }
    const message = this.orchestration.messages.insertMessage(input.message)
    this.insertRequestRow(message.id, input)
    return { kind: 'sent', message }
  }

  /**
   * Holds a request's place before anything is made for it (a new chat): the same dedupe as
   * admission, decided and stored at once, so a competing send gets this one as its duplicate.
   * `admitReservedBotRequest` then stores the mail; `releaseBotRequest` gives the place back.
   */
  reserveBotRequest(
    input: BotRequestReservation
  ): Exclude<BotRequestAdmission, { kind: 'sent' }> | { kind: 'reserved' } {
    const blocked = this.botRequestBlocked(input)
    if (blocked) {
      return blocked
    }
    this.insertRequestRow(input.messageId, input)
    return { kind: 'reserved' }
  }

  /** Stores the mail of a reserved request under the id it was reserved with; `onAdmitted` commits with it. */
  admitReservedBotRequest(
    message: MessageInsert & { id: string },
    onAdmitted?: () => void
  ): MessageRow {
    if (!this.getBotRequest(message.id)) {
      throw new Error(`bot request ${message.id} is not reserved`)
    }
    return this.withinAdmission(() => {
      const stored = this.orchestration.messages.insertMessage(message)
      onAdmitted?.()
      return stored
    })
  }

  /** Gives back a reserved place whose mail was never stored. */
  releaseBotRequest(messageId: string): void {
    if (this.orchestration.inbox.getMessageById(messageId)) {
      return
    }
    this.db.prepare('DELETE FROM bot_requests WHERE message_id = ?').run(messageId)
  }

  private insertRequestRow(
    messageId: string,
    input: Omit<BotRequestReservation, 'messageId'>
  ): void {
    this.db
      .prepare(
        `INSERT INTO bot_requests
         (message_id, root_key, from_bot_id, to_bot_id, purpose, depth, record, send_key)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        messageId,
        input.rootKey,
        input.fromBotId,
        input.toBotId,
        input.purpose,
        input.depth,
        input.record,
        input.sendKey ?? null
      )
  }

  getBotRequest(messageId: string): BotRequestRow | undefined {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: BOT_REQUEST_COLUMNS names every column of BotRequestRow.
    return this.db
      .prepare(
        `SELECT ${BOT_REQUEST_COLUMNS}, taken_by, awaiting FROM bot_requests WHERE message_id = ?`
      )
      .get(messageId) as BotRequestRow | undefined
  }

  /** True once a worker was started `--for` this question or its taker sent it on, settled or not. */
  workedOnElsewhere(messageId: string): boolean {
    // Without the index hint, table statistics can turn this into a scan of every stored record.
    return (
      this.firstMessageId(
        `SELECT for_message_id AS message_id FROM dispatch_contexts WHERE for_message_id = ?
         UNION ALL
         SELECT q.message_id FROM bot_requests q
         CROSS JOIN bot_requests f INDEXED BY idx_bot_requests_pair
           ON f.from_bot_id = q.to_bot_id AND f.rowid > q.rowid
         WHERE q.message_id = ?
           AND f.purpose <> 'status'
           AND json_valid(f.record)
           AND json_extract(f.record, '$.answersRequest') = q.message_id
         LIMIT 1`,
        messageId,
        messageId
      ) !== undefined
    )
  }

  private firstMessageId(sql: string, ...params: string[]): string | undefined {
    const id = this.db.prepare(sql).get(...params)?.message_id
    return typeof id === 'string' ? id : undefined
  }

  /** Prunes settled/dropped bot requests and outcomes involving a deleted bot; unsettled ones stay. */
  pruneSettledBotRequests(botId: string): number {
    // `workedOnElsewhere` still reads one sent on for a question that awaits its answer.
    const notForOpenQuestion = `AND NOT EXISTS (
              SELECT 1 FROM bot_requests q
              WHERE q.awaiting = 1 AND q.message_id =
                CASE WHEN json_valid(r.record) THEN json_extract(r.record, '$.answersRequest') END)`
    return this.withinAdmission(() => {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the bot_requests schema pins message_id as TEXT.
      const rows = this.db
        .prepare(
          `SELECT r.message_id
           FROM bot_requests r
           JOIN bot_request_outcomes o ON o.message_id = r.message_id
          WHERE r.to_bot_id = ?
            AND NOT EXISTS (SELECT 1 FROM messages m WHERE m.id = r.message_id AND m.read = 0)
            AND NOT EXISTS (SELECT 1 FROM messages m WHERE m.thread_id = r.message_id AND m.read = 0)
            ${notForOpenQuestion}
         UNION
         SELECT r.message_id
           FROM bot_requests r
           JOIN bot_request_outcomes o ON o.message_id = r.message_id
          WHERE r.from_bot_id = ?
            AND NOT EXISTS (SELECT 1 FROM messages m WHERE m.id = r.message_id AND m.read = 0)
            AND NOT EXISTS (SELECT 1 FROM messages m WHERE m.thread_id = r.message_id AND m.read = 0)
            ${notForOpenQuestion}`
        )
        .all(botId, botId) as { message_id: string }[]
      if (rows.length === 0) {
        return 0
      }
      const idsJson = JSON.stringify(rows.map((row) => row.message_id))
      const deleted = Number(
        this.db
          .prepare('DELETE FROM bot_requests WHERE message_id IN (SELECT value FROM json_each(?))')
          .run(idsJson).changes
      )
      this.db
        .prepare(
          'DELETE FROM bot_request_outcomes WHERE message_id IN (SELECT value FROM json_each(?))'
        )
        .run(idsJson)
      return deleted
    })
  }
}
