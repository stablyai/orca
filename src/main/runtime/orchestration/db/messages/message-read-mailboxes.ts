import type { OrchestrationDb } from '../orchestration-db'
import type { MailboxPointerReservationTarget } from './mailbox-pointer-enter-state'

export const MESSAGE_ID_UPDATE_BATCH_SIZE = 500

/** Unread mail whose pointer this terminal process already took; its queued `check` reads later mail too. */
export function hasUnreadDeliveredMessages(
  db: OrchestrationDb,
  toHandle: string,
  target: MailboxPointerReservationTarget
): boolean {
  return (
    db.db
      .prepare(
        `SELECT 1 FROM messages
         WHERE to_handle = ? AND read = 0 AND delivered_at IS NOT NULL
           AND delivery_contract = 'current_delivery'
           AND pointer_pty_id = ? AND pointer_process_incarnation = ?
         LIMIT 1`
      )
      .get(toHandle, target.ptyId, target.processIncarnation) !== undefined
  )
}

/** The mailboxes whose unread mail these ids are, read before a consuming mutation marks them read. */
export function unreadMailboxesOf(db: OrchestrationDb, ids: string[]): string[] {
  const mailboxes = new Set<string>()
  for (let offset = 0; offset < ids.length; offset += MESSAGE_ID_UPDATE_BATCH_SIZE) {
    const batch = ids.slice(offset, offset + MESSAGE_ID_UPDATE_BATCH_SIZE)
    for (const row of db.db
      .prepare(
        `SELECT DISTINCT to_handle FROM messages WHERE read = 0 AND id IN (${batch.map(() => '?').join(',')})`
      )
      .all(...batch)) {
      if (typeof row?.to_handle === 'string') {
        mailboxes.add(row.to_handle)
      }
    }
  }
  return [...mailboxes]
}
