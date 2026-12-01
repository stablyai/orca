import type { OrchestrationDb } from '../orchestration-db'

/** One switch per paired server replaces per-agent allowances: a server any agent always allowed
 *  starts on, and its waiting asks go in without a prompt. The old tables are only read. */
export function migrateV53(this: OrchestrationDb, current: number): void {
  if (current >= 53) {
    return
  }
  this.db.exec(`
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
  `)
}
