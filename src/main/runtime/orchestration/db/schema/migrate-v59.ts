import type Database from '../../../../sqlite/sync-database'
import { SHARED_RUN_COORDINATORS_SQL } from '../runs/shared-run-coordinators'
import { RUN_SENDER_GRANTS_SQL } from '../runs/run-sender-grants'
import { hasColumn } from './schema-column-probes'

export function migrateV59(db: Database.Database, current: number): void {
  if (current >= 59) {
    return
  }
  if (!hasColumn(db, 'runs', 'shared')) {
    db.exec('ALTER TABLE runs ADD COLUMN shared INTEGER NOT NULL DEFAULT 0')
  }
  db.exec(SHARED_RUN_COORDINATORS_SQL)
  db.exec(RUN_SENDER_GRANTS_SQL)
}
