import type Database from '../../../../sqlite/sync-database'
import { hasColumn } from './schema-column-probes'
import { backfillFederatedStubHomeRuns } from '../federation/federated-stub-home-run-backfill'

export function migrateV40(db: Database.Database, current: number): void {
  if (current >= 40) {
    return
  }
  if (!hasColumn(db, 'remote_dispatch_attachments', 'home_run_id')) {
    db.exec(
      "ALTER TABLE remote_dispatch_attachments ADD COLUMN home_run_id TEXT NOT NULL DEFAULT ''"
    )
  }
  // Old v1.4.198 attachments need a stub home Run so control mail remains reachable.
  backfillFederatedStubHomeRuns(db)
}
