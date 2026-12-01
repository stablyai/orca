import type { OrchestrationDb } from '../orchestration-db'

/** Stable Bot id recorded on Dispatches started for a Bot, for cross-chat/cross-Run concurrency limits. */
export function migrateV53(this: OrchestrationDb, current: number): void {
  if (current >= 53) {
    return
  }
  if (!this.hasColumn('dispatch_contexts', 'bot_id')) {
    this.db.exec('ALTER TABLE dispatch_contexts ADD COLUMN bot_id TEXT')
  }
  this.db.exec(
    'CREATE INDEX IF NOT EXISTS idx_dispatch_bot_id ON dispatch_contexts(bot_id) WHERE bot_id IS NOT NULL'
  )
  if (!this.hasColumn('worker_dispatches', 'replaces_dispatch_id')) {
    this.db.exec('ALTER TABLE worker_dispatches ADD COLUMN replaces_dispatch_id TEXT')
  }
  this.db.exec(
    `CREATE INDEX IF NOT EXISTS idx_worker_dispatches_replaces
      ON worker_dispatches(replaces_dispatch_id)
      WHERE replaces_dispatch_id IS NOT NULL AND state IN ('starting', 'start_unknown')`
  )
  if (!this.hasColumn('worker_terminal_resources', 'user_retained_slot')) {
    this.db.exec(
      'ALTER TABLE worker_terminal_resources ADD COLUMN user_retained_slot INTEGER NOT NULL DEFAULT 0'
    )
    this.db.exec(
      `UPDATE worker_terminal_resources
       SET user_retained_slot = 1
       WHERE release_state = 'retained'
         AND retained_reason IN ('user_kept', 'user_requested')`
    )
  }
}
