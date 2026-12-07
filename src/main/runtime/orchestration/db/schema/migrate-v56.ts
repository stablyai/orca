import type { OrchestrationDb } from '../orchestration-db'

/** Bound worktree instance ID stamped at worker-start time; pre-migration rows stay NULL. */
export function migrateV56(this: OrchestrationDb, current: number): void {
  if (current >= 56) {
    return
  }
  for (const [table, column] of [
    ['worker_dispatches', 'worktree_instance_id'],
    ['federated_dispatches', 'remote_worktree_instance_id'],
    ['remote_dispatch_attachments', 'worktree_instance_id']
  ] as const) {
    if (!this.hasColumn(table, column)) {
      this.db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} TEXT`)
    }
  }
}
