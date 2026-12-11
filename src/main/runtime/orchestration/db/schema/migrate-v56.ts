import type { OrchestrationDb } from '../orchestration-db'

/** The boot a worker terminal's process started in, so a later boot proves it exited. Skipped when present. */
export function migrateV56(this: OrchestrationDb, current: number): void {
  if (current >= 56) {
    return
  }
  if (!this.hasColumn('worker_terminal_resources', 'process_boot_id')) {
    this.db.exec('ALTER TABLE worker_terminal_resources ADD COLUMN process_boot_id TEXT')
  }
}
