import type { OrchestrationDb } from '../orchestration-db'

export const MESSAGE_ID_UPDATE_BATCH_SIZE = 500

/** Mail a terminal already received but has not read is covered by its queued `check`. */
export function hasUnreadDeliveredMessages(db: OrchestrationDb, toHandle: string): boolean {
  return (
    db.db
      .prepare(
        `SELECT 1 FROM messages
         WHERE to_handle = ? AND read = 0 AND delivered_at IS NOT NULL
           AND delivery_contract = 'current_delivery'
         LIMIT 1`
      )
      .get(toHandle) !== undefined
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
