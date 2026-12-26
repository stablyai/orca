import type Database from '../../../../sqlite/sync-database'
import { hasColumn } from './schema-column-probes'

/** Mail stored before Orca recorded this reads as sender not verified. */
export function migrateV59(db: Database.Database, current: number): void {
  if (current >= 59) {
    return
  }
  if (!hasColumn(db, 'messages', 'sender_unverified')) {
    db.exec('ALTER TABLE messages ADD COLUMN sender_unverified INTEGER NOT NULL DEFAULT 1')
  }
}
