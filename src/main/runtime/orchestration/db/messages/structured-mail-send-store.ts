import type { OrchestrationDb } from '../orchestration-db'
import { stampQuestionTakes, type MailTaker } from './mail-taker'
import { runLifecycleWriteTransaction } from '../lifecycle-write-transaction-runner'
import { noteQuestionEdge } from './question-edges'
import type { SqliteRow } from '../../../../sqlite/sqlite-statement'

/** One orchestration message handed to a chat session: the agent-session operation id its send used. */
export type StructuredMailSendRow = {
  mailbox_handle: string
  message_id: string
  session_id: string
  operation_id: string
  minted_at_ms: number
  /** Mailbox owner session id that delegated this send to a routed item-turn session; absent for direct sends. */
  delegated_from_session_id?: string | null
}

const SEND_COLUMNS =
  'mailbox_handle, message_id, session_id, operation_id, minted_at_ms, delegated_from_session_id'

/** A saved send, read column by column: a row whose values don't fit is not one this build wrote. */
function readStructuredMailSendRow(row: SqliteRow): StructuredMailSendRow | undefined {
  const {
    mailbox_handle,
    message_id,
    session_id,
    operation_id,
    minted_at_ms,
    delegated_from_session_id
  } = row
  return typeof mailbox_handle === 'string' &&
    typeof message_id === 'string' &&
    typeof session_id === 'string' &&
    typeof operation_id === 'string' &&
    typeof minted_at_ms === 'number'
    ? {
        mailbox_handle,
        message_id,
        session_id,
        operation_id,
        minted_at_ms,
        ...(typeof delegated_from_session_id === 'string'
          ? { delegated_from_session_id }
          : { delegated_from_session_id: null })
      }
    : undefined
}

export function getStructuredMailSends(
  this: OrchestrationDb,
  mailboxHandle: string
): StructuredMailSendRow[] {
  return this.db
    .prepare(
      `SELECT ${SEND_COLUMNS} FROM structured_mail_sends WHERE mailbox_handle = ? ORDER BY minted_at_ms`
    )
    .all(mailboxHandle)
    .flatMap((row) => readStructuredMailSendRow(row) ?? [])
}

export function getStructuredMailSend(
  this: OrchestrationDb,
  mailboxHandle: string,
  messageId: string
): StructuredMailSendRow | undefined {
  const row = this.db
    .prepare(
      `SELECT ${SEND_COLUMNS} FROM structured_mail_sends WHERE mailbox_handle = ? AND message_id = ?`
    )
    .get(mailboxHandle, messageId)
  return row && readStructuredMailSendRow(row)
}

export function getStructuredMailSendsForMessages(
  this: OrchestrationDb,
  messageIds: readonly string[]
): StructuredMailSendRow[] {
  const result: StructuredMailSendRow[] = []
  for (let offset = 0; offset < messageIds.length; offset += 256) {
    const page = messageIds.slice(offset, offset + 256)
    result.push(
      ...this.db
        .prepare(
          `SELECT ${SEND_COLUMNS} FROM structured_mail_sends
           WHERE message_id IN (${page.map(() => '?').join(',')})
           ORDER BY message_id,mailbox_handle,session_id,operation_id`
        )
        .all(...page)
        .flatMap((row) => readStructuredMailSendRow(row) ?? [])
    )
  }
  return result
}

/** Whether a chat still holds any of this mailbox's mail: one row, never all of them. */
export function hasStructuredMailSend(this: OrchestrationDb, mailboxHandle: string): boolean {
  return (
    this.db
      .prepare('SELECT 1 AS held FROM structured_mail_sends WHERE mailbox_handle = ? LIMIT 1')
      .get(mailboxHandle) !== undefined
  )
}

/** Whether the lane still holds an attempt under this id, by the session index. */
export function holdsStructuredMailSendOperation(
  this: OrchestrationDb,
  sessionId: string,
  operationId: string
): boolean {
  return (
    this.db
      .prepare(
        'SELECT 1 AS held FROM structured_mail_sends WHERE session_id = ? AND operation_id = ? LIMIT 1'
      )
      .get(sessionId, operationId) !== undefined
  )
}

/** The mailboxes whose mail one session holds, by the session index: what its release can touch. */
export function getStructuredMailSendMailboxesForSession(
  this: OrchestrationDb,
  sessionId: string
): string[] {
  return this.db
    .prepare('SELECT DISTINCT mailbox_handle FROM structured_mail_sends WHERE session_id = ?')
    .all(sessionId)
    .flatMap(({ mailbox_handle }) => (typeof mailbox_handle === 'string' ? [mailbox_handle] : []))
}

export function getStructuredMailSendMailboxes(this: OrchestrationDb): string[] {
  return this.db
    .prepare('SELECT DISTINCT mailbox_handle FROM structured_mail_sends')
    .all()
    .flatMap(({ mailbox_handle }) => (typeof mailbox_handle === 'string' ? [mailbox_handle] : []))
}

/** Reserve a send before the host call: its record and the message's delivered stamp land together,
 *  so no crash between the send and its bookkeeping leaves the message selectable again. The message
 *  stays unread. `replacing` swaps one attempt for the next only while it is still the current one,
 *  so two passes that both saw it fail cannot both send it again. False when another pass holds it. */
export function reserveStructuredMailSend(
  this: OrchestrationDb,
  row: StructuredMailSendRow,
  replacing?: string,
  whole = false
): boolean {
  return runLifecycleWriteTransaction(this.db, 'reserve_structured_mail_send', () => {
    const reserved =
      replacing === undefined
        ? this.db
            .prepare(
              `INSERT INTO structured_mail_sends
                 (mailbox_handle, message_id, session_id, operation_id, minted_at_ms, delegated_from_session_id)
               VALUES (?, ?, ?, ?, ?, ?)
               ON CONFLICT(mailbox_handle, message_id) DO NOTHING`
            )
            .run(
              row.mailbox_handle,
              row.message_id,
              row.session_id,
              row.operation_id,
              row.minted_at_ms,
              row.delegated_from_session_id ?? null
            ).changes === 1
        : this.db
            .prepare(
              `UPDATE structured_mail_sends
                  SET session_id = ?, operation_id = ?, minted_at_ms = ?, delegated_from_session_id = ?
                WHERE mailbox_handle = ? AND message_id = ? AND operation_id = ?`
            )
            .run(
              row.session_id,
              row.operation_id,
              row.minted_at_ms,
              row.delegated_from_session_id ?? null,
              row.mailbox_handle,
              row.message_id,
              replacing
            ).changes === 1
    if (reserved) {
      this.markAsDelivered([row.message_id], row.mailbox_handle)
      if (whole) {
        if (replacing === undefined) {
          this.db
            .prepare(
              `UPDATE messages SET whole_offer_operation_id = ?
                WHERE id = ? AND whole_offer_operation_id IS NULL`
            )
            .run(row.operation_id, row.message_id)
        } else {
          this.db
            .prepare(
              `UPDATE messages SET whole_offer_operation_id = ?
                WHERE id = ? AND (whole_offer_operation_id IS NULL OR whole_offer_operation_id = ?)`
            )
            .run(row.operation_id, row.message_id, replacing)
        }
      }
    }
    return reserved
  })
}

/** The chat has the card: move each message's current attempt under its id. One statement moves
 *  them all; the whole offers follow, and one left behind only makes a later card a pointer. Returns
 *  the attempts as they now stand; one another pass changed stays as it was. */
export function moveStructuredMailSends(
  this: OrchestrationDb,
  rows: readonly StructuredMailSendRow[],
  operationId: string
): StructuredMailSendRow[] {
  const moving = rows.filter((row) => row.operation_id !== operationId)
  const first = moving[0]
  if (!first) {
    return [...rows]
  }
  const marks = moving.map(() => '?').join(',')
  const ids = moving.map((row) => row.message_id)
  const from = moving.map((row) => row.operation_id)
  this.db
    .prepare(
      `UPDATE structured_mail_sends SET operation_id = ?
        WHERE mailbox_handle = ? AND session_id = ? AND message_id IN (${marks})
          AND operation_id IN (${marks})`
    )
    .run(operationId, first.mailbox_handle, first.session_id, ...ids, ...from)
  this.db
    .prepare(
      `UPDATE messages SET whole_offer_operation_id = ?
        WHERE id IN (${marks}) AND whole_offer_operation_id IN (${marks})`
    )
    .run(operationId, ...ids, ...from)
  return rows.map((row) =>
    row.operation_id !== operationId &&
    this.getStructuredMailSend(row.mailbox_handle, row.message_id)?.operation_id === operationId
      ? { ...row, operation_id: operationId }
      : row
  )
}

function deleteCurrentAttempt(db: OrchestrationDb, row: StructuredMailSendRow): boolean {
  const deleted =
    db.db
      .prepare(
        `DELETE FROM structured_mail_sends
          WHERE mailbox_handle = ? AND message_id = ? AND operation_id = ?`
      )
      .run(row.mailbox_handle, row.message_id, row.operation_id).changes === 1
  if (deleted) {
    noteQuestionEdge({ kind: 'mail', ids: [row.message_id] })
  }
  return deleted
}

/** Nothing reached the chat under this attempt: drop it and its reservation, so mail still unread is
 *  selected again by whoever owns the mailbox then. A newer attempt is left alone. */
export function releaseStructuredMailSend(
  this: OrchestrationDb,
  row: StructuredMailSendRow,
  /** The send may have reached the agent: its whole offer stays, so the next card only points. */
  keepWholeOffer = false
): boolean {
  return runLifecycleWriteTransaction(this.db, 'release_structured_mail_send', () => {
    const released = deleteCurrentAttempt(this, row)
    if (released) {
      this.markAsUndelivered([row.message_id])
    }
    if (released && !keepWholeOffer) {
      this.db
        .prepare(
          `UPDATE messages SET whole_offer_operation_id = NULL
            WHERE id = ? AND whole_offer_operation_id = ?`
        )
        .run(row.message_id, row.operation_id)
    }
    return released
  })
}

/** The chat's part is over: drop the attempt, stamping what it ended as in the same write. A record
 *  saved before reservations carries no delivered stamp; this repairs it before it goes, so the message
 *  is never selectable again. `read`: the agent or the person took it whole, so it is read too.
 *  `taker`: who the attempt handed a question to, read or not; null when it goes to another owner. */
export function retireStructuredMailSend(
  this: OrchestrationDb,
  row: StructuredMailSendRow,
  ending: { read: true; taker: MailTaker } | { read: false; taker: MailTaker | null }
): boolean {
  return runLifecycleWriteTransaction(this.db, 'retire_structured_mail_send', () => {
    const retired = deleteCurrentAttempt(this, row)
    if (retired && ending.read) {
      this.markAsReadAndDelivered([row.message_id], ending.taker)
    } else if (retired) {
      if (ending.taker) {
        stampQuestionTakes(this, [row.message_id], ending.taker)
      }
      this.db
        .prepare(
          `UPDATE messages SET delivered_at = COALESCE(delivered_at, datetime('now'))
            WHERE id = ? AND to_handle = ?`
        )
        .run(row.message_id, row.mailbox_handle)
    }
    return retired
  })
}

export type StructuredMailSendStoreMethods = {
  getStructuredMailSendsForMessages: typeof getStructuredMailSendsForMessages
  getStructuredMailSends: typeof getStructuredMailSends
  getStructuredMailSend: typeof getStructuredMailSend
  getStructuredMailSendMailboxes: typeof getStructuredMailSendMailboxes
  hasStructuredMailSend: typeof hasStructuredMailSend
  holdsStructuredMailSendOperation: typeof holdsStructuredMailSendOperation
  getStructuredMailSendMailboxesForSession: typeof getStructuredMailSendMailboxesForSession
  reserveStructuredMailSend: typeof reserveStructuredMailSend
  moveStructuredMailSends: typeof moveStructuredMailSends
  releaseStructuredMailSend: typeof releaseStructuredMailSend
  retireStructuredMailSend: typeof retireStructuredMailSend
}

export function attachStructuredMailSendStore(ctor: { prototype: object }): void {
  Object.assign(ctor.prototype, {
    getStructuredMailSendsForMessages,
    getStructuredMailSends,
    getStructuredMailSend,
    getStructuredMailSendMailboxes,
    hasStructuredMailSend,
    holdsStructuredMailSendOperation,
    getStructuredMailSendMailboxesForSession,
    reserveStructuredMailSend,
    moveStructuredMailSends,
    releaseStructuredMailSend,
    retireStructuredMailSend
  })
}
