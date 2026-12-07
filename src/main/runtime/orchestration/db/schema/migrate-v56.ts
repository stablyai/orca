import type { OrchestrationDb } from '../orchestration-db'

/** Read-only worker flag and git baseline for remote dispatch attachments. Skipped when present. */
export function migrateV56(this: OrchestrationDb, current: number): void {
  if (current >= 56) {
    return
  }
  if (!this.hasColumn('remote_dispatch_attachments', 'readonly')) {
    this.db.exec(
      'ALTER TABLE remote_dispatch_attachments ADD COLUMN readonly INTEGER NOT NULL DEFAULT 0'
    )
  }
  if (!this.hasColumn('remote_dispatch_attachments', 'readonly_baseline')) {
    this.db.exec('ALTER TABLE remote_dispatch_attachments ADD COLUMN readonly_baseline TEXT')
  }
  if (!this.hasColumn('remote_dispatch_attachments', 'settled_at')) {
    this.db.exec('ALTER TABLE remote_dispatch_attachments ADD COLUMN settled_at TEXT')
  }
}
