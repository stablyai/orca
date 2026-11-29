import type { OrchestrationDb } from '../orchestration-db'

/** Covering partial creator-pane indexes so pane-branch lookups evaluate creator_orca_session_id
 *  filters directly from the index without heap-fetches on dispatch_contexts or remote_dispatches. */
export function migrateV53(this: OrchestrationDb, current: number): void {
  if (current >= 53) {
    return
  }
  this.db.exec(`
    DROP INDEX IF EXISTS idx_dispatch_creator_pane_key;
    CREATE INDEX IF NOT EXISTS idx_dispatch_creator_pane_key
      ON dispatch_contexts(creator_pane_key, creator_orca_session_id)
      WHERE creator_pane_key IS NOT NULL;
    DROP INDEX IF EXISTS idx_remote_dispatches_creator_pane;
    CREATE INDEX IF NOT EXISTS idx_remote_dispatches_creator_pane
      ON remote_dispatches(creator_pane_key, creator_orca_session_id)
      WHERE creator_pane_key IS NOT NULL;
  `)
}
