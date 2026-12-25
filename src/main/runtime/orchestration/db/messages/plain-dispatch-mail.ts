/** Mail sent to a worker's own address is held on its Dispatch only while it works. Unread at its
 *  report, it goes back to that address, so it never becomes a follow-up Task. */
import type { OrchestrationDb } from '../orchestration-db'
import type { MessageType } from '../orchestration-records'

export const PLAIN_DISPATCH_MAIL_SCHEMA_SQL = `
  CREATE TABLE IF NOT EXISTS plain_dispatch_mail (
    message_id TEXT PRIMARY KEY,
    address TEXT NOT NULL,
    returned_from_dispatch_id TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_plain_dispatch_mail_returned
    ON plain_dispatch_mail(returned_from_dispatch_id) WHERE returned_from_dispatch_id IS NOT NULL;
`

export function recordPlainDispatchMail(
  db: OrchestrationDb,
  messageIds: readonly string[],
  address: string
): void {
  if (address.startsWith('dispatch:') || address.startsWith('run:')) {
    return
  }
  const insert = db.db.prepare(
    'INSERT OR IGNORE INTO plain_dispatch_mail (message_id, address) VALUES (?, ?)'
  )
  for (const id of messageIds) {
    insert.run(id, address)
  }
}

export function returnUnreadPlainMail(db: OrchestrationDb, dispatchId: string): void {
  const mailbox = `dispatch:${dispatchId}`
  db.db
    .prepare(
      `UPDATE plain_dispatch_mail SET returned_from_dispatch_id = ?
        WHERE message_id IN (SELECT id FROM messages
          WHERE to_handle = ? AND read = 0 AND delivery_contract = 'current_delivery')`
    )
    .run(dispatchId, mailbox)
  db.db
    .prepare(
      `UPDATE messages
          SET to_handle = (SELECT address FROM plain_dispatch_mail WHERE message_id = messages.id),
              delivered_at = CASE WHEN pointer_enter_pending = 0 THEN NULL ELSE delivered_at END,
              pointer_pty_id = CASE WHEN pointer_enter_pending = 0 THEN NULL ELSE pointer_pty_id END,
              pointer_process_incarnation =
                CASE WHEN pointer_enter_pending = 0 THEN NULL ELSE pointer_process_incarnation END
        WHERE to_handle = ? AND read = 0 AND delivery_contract = 'current_delivery'
          AND id IN (SELECT message_id FROM plain_dispatch_mail)`
    )
    .run(mailbox)
}

/** What still waits at the worker's address after its report, to wake it there. */
export function listReturnedPlainMail(
  db: OrchestrationDb,
  dispatchId: string
): { address: string; type: MessageType }[] {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the projection is exactly these two columns.
  return db.db
    .prepare(
      `SELECT DISTINCT plain.address AS address, messages.type AS type
         FROM plain_dispatch_mail AS plain JOIN messages ON messages.id = plain.message_id
        WHERE plain.returned_from_dispatch_id = ? AND messages.read = 0
          AND messages.to_handle = plain.address`
    )
    .all(dispatchId) as { address: string; type: MessageType }[]
}
