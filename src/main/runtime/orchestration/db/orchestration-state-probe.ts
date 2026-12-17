import type { OrchestrationDb } from './orchestration-db'

const RECEIPT_ONLY_AND_MARKER_TABLES: ReadonlySet<string> = new Set([
  'runs',
  'mutation_receipts',
  'mutation_caller_identities',
  'mutation_receipt_ledger',
  'orchestration_maintenance',
  'orchestration_cache_revisions',
  'removed_orchestration_work_coverage',
  'worker_dock_authority',
  'worker_dock_revision',
  'worker_dock_backfill',
  'worker_dock_delegation_backfill_scan',
  'bot_group_remote_asks_scanned',
  'paired_server_access_migration'
])

export function hasBotGroupTable(db: OrchestrationDb): boolean {
  return !!db.db
    .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'bot_groups'")
    .get()
}

/** Includes rooms awaiting home migration. Receipt-only databases may have no group tables. */
export function hasBotGroupRecords(db: OrchestrationDb): boolean {
  return hasBotGroupTable(db) && !!db.db.prepare('SELECT 1 FROM bot_groups LIMIT 1').get()
}

/** Whether the database holds any durable orchestration/relay state beyond receipts and schema markers. */
export function hasOrchestrationState(db: OrchestrationDb): boolean {
  if (db.db.prepare('SELECT 1 FROM runs WHERE legacy = 0 LIMIT 1').get()) {
    return true
  }
  const tables = db.db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
    .all()
  for (const row of tables) {
    const name = typeof row.name === 'string' ? row.name : ''
    if (!name || RECEIPT_ONLY_AND_MARKER_TABLES.has(name)) {
      continue
    }
    const quoted = `"${name.replaceAll('"', '""')}"`
    if (db.db.prepare(`SELECT 1 FROM ${quoted} LIMIT 1`).get()) {
      return true
    }
  }
  return false
}
