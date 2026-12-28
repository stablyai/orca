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

type BotRequestDuplicate = { kind: 'duplicate'; messageId: string }
type BotRequestBlock = BotRequestDuplicate | { kind: 'in_progress' }

export type BotRequestAdmission = { kind: 'sent'; message: MessageRow } | BotRequestBlock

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

function dedupeKey(input: AdmissionKey): string | undefined {
  return input.purpose === 'status' ? undefined : input.sendKey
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
  private readonly reservations = new Map<string, BotRequestReservation>()
  private readonly reservedSendKeys = new Set<string>()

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

  /** The same send was admitted and is still open. */
  botRequestDuplicate(input: AdmissionKey): BotRequestDuplicate | null {
    const key = dedupeKey(input)
    if (key) {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the bot_requests schema above pins message_id as TEXT; the adapter exposes unknown.
      const earlier = this.db
        .prepare(
          `SELECT r.message_id FROM bot_requests r
         LEFT JOIN bot_request_outcomes o ON o.message_id = r.message_id
         JOIN messages m ON m.id = r.message_id
         WHERE r.send_key = ? AND o.message_id IS NULL`
        )
        .get(key) as { message_id: string } | undefined
      if (earlier) {
        return { kind: 'duplicate', messageId: earlier.message_id }
      }
    }
    return null
  }

  botRequestBlocked(input: AdmissionKey): BotRequestBlock | null {
    const duplicate = this.botRequestDuplicate(input)
    const key = dedupeKey(input)
    return duplicate ?? (key && this.reservedSendKeys.has(key) ? { kind: 'in_progress' } : null)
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
   * Holds a place while the host makes a chat. Only admission writes the request and its mail.
   */
  reserveBotRequest(input: BotRequestReservation): BotRequestBlock | { kind: 'reserved' } {
    const blocked = this.botRequestBlocked(input)
    if (blocked) {
      return blocked
    }
    if (this.reservations.has(input.messageId)) {
      return { kind: 'in_progress' }
    }
    this.reservations.set(input.messageId, input)
    const key = dedupeKey(input)
    if (key) {
      this.reservedSendKeys.add(key)
    }
    return { kind: 'reserved' }
  }

  /** Stores the mail of a reserved request under the id it was reserved with; `onAdmitted` commits with it. */
  admitReservedBotRequest(
    message: MessageInsert & { id: string },
    onAdmitted?: () => void
  ): MessageRow {
    const reservation = this.reservations.get(message.id)
    if (!reservation) {
      throw new Error(`bot request ${message.id} is not reserved`)
    }
    const stored = this.withinAdmission(() => {
      this.insertRequestRow(message.id, reservation)
      const stored = this.orchestration.messages.insertMessage(message)
      onAdmitted?.()
      return stored
    })
    this.releaseBotRequest(message.id)
    return stored
  }

  /** Gives back a reserved place whose mail was never stored. */
  releaseBotRequest(messageId: string): void {
    const reservation = this.reservations.get(messageId)
    if (reservation) {
      this.reservations.delete(messageId)
      const key = dedupeKey(reservation)
      if (key) {
        this.reservedSendKeys.delete(key)
      }
      return
    }
    if (this.orchestration.inbox.getMessageById(messageId)) {
      return
    }
    // Older hosts could persist a reservation before storing the mail.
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

  /** Prunes settled/dropped bot requests and outcomes involving a deleted bot; unsettled ones stay. */
  pruneSettledBotRequests(botId: string): number {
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
         UNION
         SELECT r.message_id
           FROM bot_requests r
           JOIN bot_request_outcomes o ON o.message_id = r.message_id
          WHERE r.from_bot_id = ?
            AND NOT EXISTS (SELECT 1 FROM messages m WHERE m.id = r.message_id AND m.read = 0)
            AND NOT EXISTS (SELECT 1 FROM messages m WHERE m.thread_id = r.message_id AND m.read = 0)`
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
