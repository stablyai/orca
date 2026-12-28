import type Database from '../../../../sqlite/sync-database'
import { hasColumn } from './schema-column-probes'

/** A follow-up Dispatch's link to the worker it continues, mail its worker left unread when it reported, and the conversation a closed worker reopens. */
export function migrateV46(db: Database.Database, current: number): void {
  if (current >= 46) {
    return
  }
  if (!hasColumn(db, 'dispatch_contexts', 'follow_up_of_dispatch_id')) {
    db.exec('ALTER TABLE dispatch_contexts ADD COLUMN follow_up_of_dispatch_id TEXT')
  }
  if (!hasColumn(db, 'dispatch_contexts', 'follow_up_mail_at')) {
    db.exec('ALTER TABLE dispatch_contexts ADD COLUMN follow_up_mail_at TEXT')
  }
  if (!hasColumn(db, 'worker_terminal_resources', 'resume_session')) {
    db.exec('ALTER TABLE worker_terminal_resources ADD COLUMN resume_session TEXT')
  }
  db.exec(`
    CREATE UNIQUE INDEX IF NOT EXISTS idx_dispatch_contexts_follow_up_of
      ON dispatch_contexts(follow_up_of_dispatch_id) WHERE follow_up_of_dispatch_id IS NOT NULL;
  `)
}
