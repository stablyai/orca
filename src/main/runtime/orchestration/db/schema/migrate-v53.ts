import type { OrchestrationDb } from '../orchestration-db'

const DISPATCH_BRIEF_COLUMNS = ['brief_fetched_at', 'brief_context'] as const

function addMissingDispatchBriefColumns(db: OrchestrationDb): void {
  for (const column of DISPATCH_BRIEF_COLUMNS) {
    if (!db.hasColumn('dispatch_contexts', column)) {
      db.db.exec(`ALTER TABLE dispatch_contexts ADD COLUMN ${column} TEXT`)
    }
  }
}

/** Ensures the v53 brief columns exist without changing user_version when stamped ahead by another branch. */
export function ensureDispatchBriefColumns(this: OrchestrationDb): void {
  if (DISPATCH_BRIEF_COLUMNS.every((column) => this.hasColumn('dispatch_contexts', column))) {
    return
  }
  if (this.db.isTransaction) {
    addMissingDispatchBriefColumns(this)
    return
  }
  this.db.exec('BEGIN IMMEDIATE')
  try {
    addMissingDispatchBriefColumns(this)
    this.db.exec('COMMIT')
  } catch (err) {
    this.db.exec('ROLLBACK')
    throw err
  }
}

/** Server-side brief fetch proof and optional dispatch-scoped brief context for `orchestration brief`. */
export function migrateV53(this: OrchestrationDb, current: number): void {
  if (current >= 53) {
    return
  }
  addMissingDispatchBriefColumns(this)
}
