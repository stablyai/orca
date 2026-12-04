import type SyncDatabase from '../sqlite/sync-database'
import type { SqliteMigration } from '../sqlite/sqlite-schema-write-floor'
import { BOT_PR_WATCH_MIGRATION_SQL } from './bot-pr-watch-tables'

// Whose item it is: the teammates' Orca accounts (a JSON array) when a chat for them made it; NULL is
// the owner's, which every older row and every older build's insert reads as. Added at open, not as a
// step, so builds without write floors keep writing the file.
const ITEMS_ACCOUNTS_COLUMN_SQL = 'ALTER TABLE items ADD COLUMN acts_for_accounts TEXT'
const PREVIEW_VERSION = 5

function ensureBotItemsReassignColumns(db: SyncDatabase): void {
  for (const [name, definition] of [
    ['assignee_kind', 'TEXT'],
    ['reassign_event', 'INTEGER']
  ] as const) {
    if (!db.prepare("SELECT 1 FROM pragma_table_info('items') WHERE name = ?").get(name)) {
      db.exec(`ALTER TABLE items ADD COLUMN ${name} ${definition}`)
    }
  }
}

/** Step 5 (main #56247): idempotent in case a sharing build already added these columns. */
export const BOT_ITEMS_REASSIGN_STEP: SqliteMigration = {
  raisesWriteFloor: true,
  sql: 'ALTER TABLE items ADD COLUMN assignee_kind TEXT; ALTER TABLE items ADD COLUMN reassign_event INTEGER;',
  apply: ensureBotItemsReassignColumns
}

/** Step 6 (main #56615): persistent PR-watch table; idempotent via IF NOT EXISTS. */
export const BOT_ITEMS_PR_WATCH_STEP: SqliteMigration = {
  raisesWriteFloor: false,
  sql: BOT_PR_WATCH_MIGRATION_SQL
}

/** Step 7 (sharing catch-up, after main's steps 5-6): repairs files stamped v5 by an earlier sharing
 *  preview (missing reassign columns) or v6 by the prior sharing merge (missing bot_pr_watches),
 *  while keeping write_floor at 5 so main #56247/#56615 builds can still write. */
export const SHARING_PREVIEW_CATCHUP_STEP: SqliteMigration = {
  raisesWriteFloor: false,
  sql: 'SELECT 1',
  apply: (db) => {
    ensureBotItemsReassignColumns(db)
    db.exec(BOT_PR_WATCH_MIGRATION_SQL)
  }
}

function hasItemsAccountsColumn(db: SyncDatabase): boolean {
  return !!db
    .prepare("SELECT 1 FROM pragma_table_info('items') WHERE name = 'acts_for_accounts'")
    .get()
}

/** Call once this build's steps have run. */
export function ensureItemsAccountsColumn(db: SyncDatabase): void {
  if (!hasItemsAccountsColumn(db)) {
    inWriteTransaction(db, () => {
      // Another opener may have added it while this one waited for the lock.
      if (!hasItemsAccountsColumn(db)) {
        db.exec(ITEMS_ACCOUNTS_COLUMN_SQL)
      }
    })
  }
}

/** Builds without write floors open any file above 4 read-only. A preview's version-5 file is a
 *  version-4 file plus the column, so it goes back to 4, once; its column and rows stay. */
export function returnPreviewAccountsStep(db: SyncDatabase, knownSteps: number): void {
  if (knownSteps !== PREVIEW_VERSION - 1) {
    return
  }
  const isPreviewFile = (): boolean =>
    Number(db.pragma('user_version', { simple: true })) === PREVIEW_VERSION
  if (isPreviewFile()) {
    inWriteTransaction(db, () => {
      if (isPreviewFile()) {
        db.exec(`PRAGMA user_version = ${PREVIEW_VERSION - 1}`)
      }
    })
  }
}

function inWriteTransaction(db: SyncDatabase, write: () => void): void {
  db.exec('BEGIN IMMEDIATE')
  try {
    write()
    db.exec('COMMIT')
  } catch (error) {
    if (db.isTransaction) {
      db.exec('ROLLBACK')
    }
    throw error
  }
}
