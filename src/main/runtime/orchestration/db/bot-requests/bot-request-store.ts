// Mail one bot (or something acting for one) sent another, with the record Orca wrote for it: who asked,
// where, and for which original message. Its own table, made on every open like the removed-work
// record; changes to it are numbered migrations (migrate-v48).
import type { MessageRow } from '../orchestration-records'
import type { MessageInsert } from '../messages/message-insert'
import { everyColumnOf } from '../row-column-lists'
import type { OrchestrationDb } from '../orchestration-db'
import type { BotRequestPurpose } from '../../../../bots/bot-request-policy'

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

/** Key: a database instance. Value: the request ids it reserved and has neither admitted nor released. */
const heldReservations = new WeakMap<OrchestrationDb, Set<string>>()

/**
 * Stores the mail and its request record together, or neither: the same send again while the first
 * is still open returns the first.
 */
export function admitBotRequest(
  this: OrchestrationDb,
  input: {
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
): BotRequestAdmission {
  return withinAdmission(this, () => {
    const admission = admitWithin(this, input)
    if (admission.kind === 'sent') {
      input.onAdmitted?.()
    }
    return admission
  })
}

function withinAdmission<T>(db: OrchestrationDb, write: () => T): T {
  db.db.exec(`SAVEPOINT ${SAVEPOINT}`)
  try {
    const result = write()
    db.db.exec(`RELEASE ${SAVEPOINT}`)
    return result
  } catch (error) {
    // An I/O error can end the whole transaction first; rolling back then would hide it.
    if (db.db.isTransaction) {
      db.db.exec(`ROLLBACK TO ${SAVEPOINT}`)
      db.db.exec(`RELEASE ${SAVEPOINT}`)
    }
    throw error
  }
}

type AdmissionKey = Pick<Parameters<typeof admitBotRequest>[0], 'sendKey' | 'purpose'>

/** Why this request can't reach this bot now: the same send is still open. A new request to a bot
 *  the chain already reached is no duplicate. */
export function botRequestBlocked(
  this: OrchestrationDb,
  input: AdmissionKey
): Exclude<BotRequestAdmission, { kind: 'sent' }> | null {
  // Status holds no place: information sent twice is sent twice.
  if (input.sendKey && input.purpose !== 'status') {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the bot_requests schema above pins message_id as TEXT and EXISTS to 0 or 1; the adapter exposes unknown.
    const earlier = this.db
      .prepare(
        `SELECT r.message_id, EXISTS (SELECT 1 FROM messages m WHERE m.id = r.message_id) AS mailed
           FROM bot_requests r
           LEFT JOIN bot_request_outcomes o ON o.message_id = r.message_id
         WHERE r.send_key = ? AND o.message_id IS NULL
         ORDER BY mailed DESC`
      )
      .all(input.sendKey) as { message_id: string; mailed: number }[]
    const heldMessageIds = heldReservations.get(this)
    // Only live reservations without mail block; delivered mail gives the retry its original receipt.
    const blocking = earlier.find((row) => row.mailed === 1 || heldMessageIds?.has(row.message_id))
    if (blocking) {
      return { kind: 'duplicate', messageId: blocking.message_id }
    }
  }
  return null
}

function admitWithin(
  db: OrchestrationDb,
  input: Parameters<typeof admitBotRequest>[0]
): BotRequestAdmission {
  const blocked = db.botRequestBlocked(input)
  if (blocked) {
    return blocked
  }
  const message = db.insertMessage(input.message)
  insertRequestRow(db, message.id, input)
  return { kind: 'sent', message }
}

type BotRequestReservation = Omit<
  Parameters<typeof admitBotRequest>[0],
  'message' | 'onAdmitted'
> & {
  messageId: string
}

/**
 * Holds a request's place before anything is made for it (a new chat): the same dedupe as
 * admission, decided and stored at once, so a competing send gets this one as its duplicate.
 * `admitReservedBotRequest` then stores the mail; `releaseBotRequest` gives the place back.
 */
export function reserveBotRequest(
  this: OrchestrationDb,
  input: BotRequestReservation
): Exclude<BotRequestAdmission, { kind: 'sent' }> | { kind: 'reserved' } {
  const blocked = this.botRequestBlocked(input)
  if (blocked) {
    return blocked
  }
  // A restarted delivery may reuse its message id: take over its orphaned row instead of inserting it twice.
  if (this.getMessageById(input.messageId) || !this.getBotRequest(input.messageId)) {
    insertRequestRow(this, input.messageId, input)
  }
  const heldMessageIds = heldReservations.get(this) ?? new Set<string>()
  heldReservations.set(this, heldMessageIds)
  heldMessageIds.add(input.messageId)
  return { kind: 'reserved' }
}

/** Stores the mail of a reserved request under the id it was reserved with; `onAdmitted` commits with it. */
export function admitReservedBotRequest(
  this: OrchestrationDb,
  message: MessageInsert & { id: string },
  onAdmitted?: () => void
): MessageRow {
  if (!this.getBotRequest(message.id)) {
    throw new Error(`bot request ${message.id} is not reserved`)
  }
  const stored = withinAdmission(this, () => {
    const admitted = this.insertMessage(message)
    onAdmitted?.()
    return admitted
  })
  // After commit: a rollback leaves the row reserved and still held here.
  heldReservations.get(this)?.delete(message.id)
  return stored
}

/** Gives back a reserved place whose mail was never stored. */
export function releaseBotRequest(this: OrchestrationDb, messageId: string): void {
  heldReservations.get(this)?.delete(messageId)
  if (this.getMessageById(messageId)) {
    return
  }
  this.db.prepare('DELETE FROM bot_requests WHERE message_id = ?').run(messageId)
}

function insertRequestRow(
  db: OrchestrationDb,
  messageId: string,
  input: Omit<BotRequestReservation, 'messageId'>
): void {
  db.db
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

export function getBotRequest(this: OrchestrationDb, messageId: string): BotRequestRow | undefined {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: BOT_REQUEST_COLUMNS names every column of BotRequestRow.
  return this.db
    .prepare(
      `SELECT ${BOT_REQUEST_COLUMNS}, taken_by, awaiting FROM bot_requests WHERE message_id = ?`
    )
    .get(messageId) as BotRequestRow | undefined
}

/** Prunes settled/dropped bot requests and outcomes involving a deleted bot; unsettled ones stay. */
export function pruneSettledBotRequests(this: OrchestrationDb, botId: string): number {
  return withinAdmission(this, () => {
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

export type BotRequestStoreMethods = {
  admitBotRequest: typeof admitBotRequest
  reserveBotRequest: typeof reserveBotRequest
  admitReservedBotRequest: typeof admitReservedBotRequest
  releaseBotRequest: typeof releaseBotRequest
  botRequestBlocked: typeof botRequestBlocked
  getBotRequest: typeof getBotRequest
  pruneSettledBotRequests: typeof pruneSettledBotRequests
}

export function attachBotRequestStore(ctor: { prototype: object }): void {
  Object.assign(ctor.prototype, {
    admitBotRequest,
    reserveBotRequest,
    admitReservedBotRequest,
    releaseBotRequest,
    botRequestBlocked,
    getBotRequest,
    pruneSettledBotRequests
  })
}
