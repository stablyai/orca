import type { OrchestrationDb } from '../orchestration-db'

// Rerouting a message away from the interrupted worker must make it eligible in its new mailbox.
export const TERMINAL_IDLE_MAIL_ELIGIBLE =
  '(terminal_idle_mailbox IS NULL OR terminal_idle_mailbox <> to_handle)'

const PENDING_TERMINAL_IDLE_MAIL =
  'terminal_idle_mailbox IS NOT NULL AND read = 0 AND terminal_idle_mailbox = to_handle'

export function hasTerminalIdleMail(db: OrchestrationDb, mailbox?: string): boolean {
  const row =
    mailbox === undefined
      ? db.db.prepare(`SELECT 1 FROM messages WHERE ${PENDING_TERMINAL_IDLE_MAIL} LIMIT 1`).get()
      : db.db
          .prepare(
            `SELECT 1 FROM messages WHERE ${PENDING_TERMINAL_IDLE_MAIL} AND terminal_idle_mailbox = ? LIMIT 1`
          )
          .get(mailbox)
  return row !== undefined
}

export function releaseTerminalIdleMail(db: OrchestrationDb, mailbox: string): void {
  db.db
    .prepare(
      `UPDATE messages SET terminal_idle_mailbox = NULL WHERE ${PENDING_TERMINAL_IDLE_MAIL} AND terminal_idle_mailbox = ?`
    )
    .run(mailbox)
}
