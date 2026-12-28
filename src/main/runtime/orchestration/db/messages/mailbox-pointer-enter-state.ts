import type { MessageRow } from '../orchestration-records'
import type { OrchestrationDb } from '../orchestration-db'
import { ORCHESTRATION_DELIVERY_BATCH_LIMIT } from './mailbox-routing-page'
import { MAIL_PRIORITY_ORDER_SQL } from './message-priority-order'
import { stampQuestionTakes, type MailTaker } from './mail-taker'
import { MESSAGE_COLUMN_LIST } from '../row-column-lists'

export const MAILBOX_POINTER_RESERVED = 1
export const MAILBOX_POINTER_WRITE_ATTEMPTED = 2
export const MAILBOX_POINTER_ENTER_ATTEMPTED = 3
const POINTER_WORK_HANDLE_BATCH = 500

export type MailboxPointerReservationTarget = {
  ptyId: string
  processIncarnation: string
}

export function getPendingMailboxPointerMessages(
  this: OrchestrationDb,
  mailboxHandle: string
): MessageRow[] {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: MESSAGE_COLUMN_LIST names every MessageRow column.
  return this.db
    .prepare(
      `SELECT ${MESSAGE_COLUMN_LIST} FROM messages INDEXED BY idx_messages_pending_pointer_enter
       WHERE to_handle = ? AND read = 0 AND pointer_enter_pending > 0
         AND delivery_contract = 'current_delivery'
       ORDER BY ${MAIL_PRIORITY_ORDER_SQL} LIMIT ?`
    )
    .all(mailboxHandle, ORCHESTRATION_DELIVERY_BATCH_LIMIT) as MessageRow[]
}

export function getPendingMailboxPointerHandles(this: OrchestrationDb): string[] {
  return (
    this.db
      .prepare(
        `SELECT DISTINCT to_handle FROM messages
         WHERE read = 0 AND pointer_enter_pending > 0
           AND delivery_contract = 'current_delivery'`
      )
      .all() as { to_handle: string }[]
  ).map((row) => row.to_handle)
}

/** The mailboxes among `toHandles` with unread mail that is undelivered or held by a pointer reservation. */
export function getMailboxesWithPointerWork(
  this: OrchestrationDb,
  toHandles: string[]
): Set<string> {
  const found = new Set<string>()
  for (let offset = 0; offset < toHandles.length; offset += POINTER_WORK_HANDLE_BATCH) {
    const batch = toHandles.slice(offset, offset + POINTER_WORK_HANDLE_BATCH)
    const rows = this.db
      .prepare(
        `SELECT DISTINCT to_handle FROM messages
         WHERE read = 0 AND delivery_contract = 'current_delivery'
           AND (delivered_at IS NULL OR pointer_enter_pending > 0)
           AND to_handle IN (${batch.map(() => '?').join(',')})`
      )
      .all(...batch)
    for (const row of rows) {
      if (typeof row?.to_handle === 'string') {
        found.add(row.to_handle)
      }
    }
  }
  return found
}

export function stageMailboxPointerEnter(
  this: OrchestrationDb,
  ids: string[],
  target: MailboxPointerReservationTarget
): boolean {
  this.releasedPointerPtyIds.delete(target.ptyId)
  return (
    mutatePointerMessages(
      this,
      ids,
      (placeholders) => ({
        sql: `UPDATE messages
          SET pointer_enter_pending = ?,
              pointer_pty_id = ?, pointer_process_incarnation = ?
          WHERE read = 0 AND pointer_enter_pending = 0
            AND id IN (${placeholders})`,
        leadingParams: [MAILBOX_POINTER_RESERVED, target.ptyId, target.processIncarnation]
      }),
      { requireAll: true }
    ) === ids.length
  )
}

export function markMailboxPointerWriteAttempted(
  this: OrchestrationDb,
  ids: string[],
  target: MailboxPointerReservationTarget
): boolean {
  return (
    mutatePointerMessages(
      this,
      ids,
      (placeholders) => ({
        sql: `UPDATE messages
          SET pointer_enter_pending = ?
          WHERE read = 0 AND pointer_enter_pending = ?
            AND pointer_pty_id = ? AND pointer_process_incarnation = ?
            AND id IN (${placeholders})`,
        leadingParams: [
          MAILBOX_POINTER_WRITE_ATTEMPTED,
          MAILBOX_POINTER_RESERVED,
          target.ptyId,
          target.processIncarnation
        ]
      }),
      { requireAll: true }
    ) === ids.length
  )
}

export function markMailboxPointerEnterAttempted(
  this: OrchestrationDb,
  ids: string[],
  target: MailboxPointerReservationTarget
): boolean {
  return (
    mutatePointerMessages(
      this,
      ids,
      (placeholders) => ({
        sql: `UPDATE messages
          SET pointer_enter_pending = ?
          WHERE read = 0 AND pointer_enter_pending = ?
            AND pointer_pty_id = ? AND pointer_process_incarnation = ?
            AND id IN (${placeholders})`,
        leadingParams: [
          MAILBOX_POINTER_ENTER_ATTEMPTED,
          MAILBOX_POINTER_WRITE_ATTEMPTED,
          target.ptyId,
          target.processIncarnation
        ]
      }),
      { requireAll: true }
    ) === ids.length
  )
}

export function settleMailboxPointerEnter(
  this: OrchestrationDb,
  ids: string[],
  target: MailboxPointerReservationTarget,
  expectedPhases: readonly number[],
  /** The terminal shown the pointer, which takes its questions; null when unknown. `inTurn` when
   *  its Enter submitted the pointer, so the take is in its own turn. */
  take: { taker: MailTaker; inTurn: boolean } | null = null
): void {
  if (expectedPhases.length === 0) {
    return
  }
  if (take) {
    stampQuestionTakes(this, pointersHeldBy(this, ids, target, expectedPhases), take.taker, {
      inTurn: take.inTurn
    })
  }
  mutatePointerMessages(this, ids, (placeholders) => ({
    sql: `UPDATE messages
          SET delivered_at = COALESCE(delivered_at, datetime('now')),
              pointer_enter_pending = 0, pointer_pty_id = NULL,
              pointer_process_incarnation = NULL
          WHERE ((pointer_pty_id = ? AND pointer_process_incarnation = ?
              AND pointer_enter_pending IN (${expectedPhases.map(() => '?').join(',')}))
            -- A check that read the mail cleared this claim; the pointer was still shown.
            OR (read = 1 AND pointer_enter_pending = 0))
            AND id IN (${placeholders})`,
    leadingParams: [target.ptyId, target.processIncarnation, ...expectedPhases]
  }))
}

export function releaseMailboxPointerEnter(
  this: OrchestrationDb,
  ids: string[],
  target: MailboxPointerReservationTarget,
  expectedPhases: readonly number[]
): void {
  if (expectedPhases.length === 0) {
    return
  }
  mutatePointerMessages(this, ids, (placeholders) => ({
    sql: `UPDATE messages
          SET delivered_at = NULL, pointer_enter_pending = 0,
              pointer_pty_id = NULL, pointer_process_incarnation = NULL
          WHERE read = 0 AND pointer_pty_id = ? AND pointer_process_incarnation = ?
            AND pointer_enter_pending IN (${expectedPhases.map(() => '?').join(',')})
            AND id IN (${placeholders})`,
    leadingParams: [target.ptyId, target.processIncarnation, ...expectedPhases]
  }))
}

const RELEASED_POINTER_PTY_CAP = 4096

export function releasePendingMailboxPointerForPty(this: OrchestrationDb, ptyId: string): void {
  // Only staging writes a PTY's pointer and staging evicts it, so a released PTY has none left.
  if (this.releasedPointerPtyIds.has(ptyId)) {
    return
  }
  this.db
    .prepare(
      `UPDATE messages
       SET delivered_at = CASE
             WHEN read = 0 AND pointer_enter_pending = ? THEN NULL
             WHEN read = 0 THEN COALESCE(delivered_at, datetime('now'))
             ELSE delivered_at
           END,
           pointer_enter_pending = 0, pointer_pty_id = NULL,
           pointer_process_incarnation = NULL
       WHERE pointer_enter_pending > 0 AND pointer_pty_id = ?`
    )
    .run(MAILBOX_POINTER_RESERVED, ptyId)
  // An enclosing transaction can still roll the release back, so only a committed one is remembered.
  if (!this.db.isTransaction) {
    // Forgetting is always safe (one more release per PTY), so a full set resets instead of growing.
    if (this.releasedPointerPtyIds.size >= RELEASED_POINTER_PTY_CAP) {
      this.releasedPointerPtyIds.clear()
    }
    this.releasedPointerPtyIds.add(ptyId)
  }
}

/** Whether a pointer reservation still names this PTY (partial index idx_messages_pending_pointer_pty). */
export function hasPendingMailboxPointerForPty(this: OrchestrationDb, ptyId: string): boolean {
  return (
    !this.releasedPointerPtyIds.has(ptyId) &&
    this.db
      .prepare(
        'SELECT 1 FROM messages WHERE pointer_enter_pending > 0 AND pointer_pty_id = ? LIMIT 1'
      )
      .get(ptyId) !== undefined
  )
}

/** An exited PTY leaves the released set; a reused id then runs one release on its first working edge. */
export function forgetReleasedPointerPty(this: OrchestrationDb, ptyId: string): void {
  this.releasedPointerPtyIds.delete(ptyId)
}

function pointersHeldBy(
  db: OrchestrationDb,
  ids: string[],
  target: MailboxPointerReservationTarget,
  expectedPhases: readonly number[]
): string[] {
  const held: string[] = []
  for (let offset = 0; offset < ids.length; offset += ORCHESTRATION_DELIVERY_BATCH_LIMIT) {
    const batch = ids.slice(offset, offset + ORCHESTRATION_DELIVERY_BATCH_LIMIT)
    for (const row of db.db
      .prepare(
        `SELECT id FROM messages
         WHERE pointer_pty_id = ? AND pointer_process_incarnation = ?
           AND pointer_enter_pending IN (${expectedPhases.map(() => '?').join(',')})
           AND id IN (${batch.map(() => '?').join(',')})`
      )
      .all(target.ptyId, target.processIncarnation, ...expectedPhases, ...batch)) {
      if (typeof row.id === 'string') {
        held.push(row.id)
      }
    }
  }
  return held
}

function mutatePointerMessages(
  db: OrchestrationDb,
  ids: string[],
  build: (placeholders: string) => { sql: string; leadingParams: (string | number)[] },
  options?: { requireAll?: boolean }
): number {
  if (ids.length === 0) {
    return 0
  }
  let changed = 0
  db.db.exec('SAVEPOINT mailbox_pointer_enter_mutation')
  try {
    for (let offset = 0; offset < ids.length; offset += ORCHESTRATION_DELIVERY_BATCH_LIMIT) {
      const batch = ids.slice(offset, offset + ORCHESTRATION_DELIVERY_BATCH_LIMIT)
      const mutation = build(batch.map(() => '?').join(','))
      changed += Number(
        db.db.prepare(mutation.sql).run(...mutation.leadingParams, ...batch).changes
      )
    }
    if (options?.requireAll && changed !== ids.length) {
      db.db.exec('ROLLBACK TO mailbox_pointer_enter_mutation')
      db.db.exec('RELEASE mailbox_pointer_enter_mutation')
      return 0
    }
    db.db.exec('RELEASE mailbox_pointer_enter_mutation')
    return changed
  } catch (error) {
    db.db.exec('ROLLBACK TO mailbox_pointer_enter_mutation')
    db.db.exec('RELEASE mailbox_pointer_enter_mutation')
    throw error
  }
}

const MAILBOX_POINTER_ENTER_STATE_METHODS = {
  getPendingMailboxPointerMessages,
  getPendingMailboxPointerHandles,
  getMailboxesWithPointerWork,
  stageMailboxPointerEnter,
  markMailboxPointerWriteAttempted,
  markMailboxPointerEnterAttempted,
  settleMailboxPointerEnter,
  releaseMailboxPointerEnter,
  releasePendingMailboxPointerForPty,
  hasPendingMailboxPointerForPty,
  forgetReleasedPointerPty
}

export type MailboxPointerEnterStateMethods = typeof MAILBOX_POINTER_ENTER_STATE_METHODS

export function attachMailboxPointerEnterState(ctor: { prototype: object }): void {
  Object.assign(ctor.prototype, MAILBOX_POINTER_ENTER_STATE_METHODS)
}
