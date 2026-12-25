import type Database from '../../../../sqlite/sync-database'
import { runLifecycleWriteTransaction } from '../lifecycle-write-transaction-runner'

// Carries over prior per-agent Always grants (paired_server_allowances.always = 1) once into the
// per-computer switch table. Old grant and introduction rows stay untouched for older builds; the
// marker commits with the carried-over rows so later starts never override user changes.
export function migratePairedServerAccessFromAllowances(db: Database.Database): void {
  const isMigrated = () =>
    Boolean(db.prepare('SELECT 1 FROM paired_server_access_migration WHERE id = 1').get())
  if (isMigrated()) {
    return
  }
  runLifecycleWriteTransaction(db, 'paired_server_access_migration', () => {
    if (isMigrated()) {
      return
    }
    db.exec(`
      INSERT OR IGNORE INTO paired_server_access (server_key, environment_id, state)
      SELECT a.server_key, a.environment_id, 'allowed'
      FROM paired_server_allowances a
      WHERE a.always = 1
        AND a.rowid = (
          SELECT a2.rowid FROM paired_server_allowances a2
          WHERE a2.server_key = a.server_key AND a2.always = 1
          ORDER BY a2.created_at DESC, a2.rowid DESC
          LIMIT 1
        );
      UPDATE paired_server_asks SET state = 'admit'
      WHERE state = 'card'
        AND server_key IN (SELECT server_key FROM paired_server_access WHERE state = 'allowed');
      INSERT OR IGNORE INTO paired_server_access_migration (id) VALUES (1);
    `)
  })
}
