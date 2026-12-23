import type Database from '../../../sqlite/sync-database'
import { runJournalTransaction } from './journal-database'

/**
 * Splits the reopen hold by cause without a user_version change: released builds name their
 * columns and never read these. Every mark written before this upgrade becomes a hold that waits
 * for the person, since its cause is unknown. The check, columns and backfill commit together, so
 * a crash can never leave the column present but unfilled.
 */
export function ensureJournalQueueHoldColumns(db: Database.Database): void {
  const present = (column: string): boolean =>
    db.prepare(`SELECT 1 FROM pragma_table_info('journal_chat_state') WHERE name=?`).get(column) !==
    undefined
  if (
    present('queue_held_sequence') &&
    present('queue_restart_released_sequence') &&
    present('queue_mail_held_sequence') &&
    present('queue_lost_held_json')
  ) {
    return
  }
  runJournalTransaction(db, () => {
    if (!present('queue_held_sequence')) {
      db.exec(
        'ALTER TABLE journal_chat_state ADD COLUMN queue_held_sequence INTEGER NOT NULL DEFAULT 0'
      )
      db.exec('UPDATE journal_chat_state SET queue_held_sequence=queue_reopened_sequence')
    }
    if (!present('queue_restart_released_sequence')) {
      db.exec(
        'ALTER TABLE journal_chat_state ADD COLUMN queue_restart_released_sequence INTEGER NOT NULL DEFAULT 0'
      )
    }
    if (!present('queue_mail_held_sequence')) {
      db.exec(
        'ALTER TABLE journal_chat_state ADD COLUMN queue_mail_held_sequence INTEGER NOT NULL DEFAULT 0'
      )
    }
    if (!present('queue_lost_held_json')) {
      db.exec('ALTER TABLE journal_chat_state ADD COLUMN queue_lost_held_json TEXT')
    }
  })
}
