import type { OrchestrationDb } from '../orchestration-db'
import { UNDELIVERED_UNREAD_MAIL_SQL } from './undelivered-inbox-query'

const RESTORED_SEND_SQL = `FROM structured_mail_sends s JOIN messages m
  ON m.id = s.message_id AND m.to_handle = s.mailbox_handle
  WHERE m.sequence <= ? AND m.read = 0`

export function getRestoredMailboxes(db: OrchestrationDb): string[] {
  if (!db.restoredMailThrough) {
    return []
  }
  return db.db
    .prepare(
      `SELECT to_handle AS handle FROM messages INDEXED BY idx_messages_mail_wake_candidate
       WHERE ${UNDELIVERED_UNREAD_MAIL_SQL} AND sequence <= ?
       UNION SELECT s.mailbox_handle ${RESTORED_SEND_SQL}`
    )
    .all(db.restoredMailThrough, db.restoredMailThrough)
    .map(({ handle }) => String(handle))
}

export function hasRestoredMail(db: OrchestrationDb, handle: string): boolean {
  return Boolean(
    db.db
      .prepare(
        `SELECT EXISTS(
           SELECT 1 FROM messages INDEXED BY idx_messages_mail_wake_candidate
           WHERE to_handle = ? AND sequence <= ? AND ${UNDELIVERED_UNREAD_MAIL_SQL}
         ) OR EXISTS(
           SELECT 1 ${RESTORED_SEND_SQL} AND s.mailbox_handle = ?
         ) AS owed`
      )
      .get(handle, db.restoredMailThrough, db.restoredMailThrough, handle)?.owed
  )
}
