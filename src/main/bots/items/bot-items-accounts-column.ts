import type SyncDatabase from '../../sqlite/sync-database'
import type { SqliteMigration } from '../../sqlite/sqlite-schema-write-floor'
import { BOT_PR_WATCH_MIGRATION_SQL } from '../automations/bot-pr-watch-tables'

// Whose item it is: the teammates' Orca accounts (a JSON array) when a chat for them made it; NULL is
// the owner's, which every older row and every older build's insert reads as. Added at open, not as a
// step, so builds without write floors keep writing the file.
const ITEMS_ACCOUNTS_COLUMN_SQL = 'ALTER TABLE items ADD COLUMN acts_for_accounts TEXT'

/** Partial covering indexes for `BotItemsReads.needsYou` (both unscoped and people-scoped). */
export const NEEDS_YOU_COVERING_INDEXES_SQL = `
  CREATE INDEX IF NOT EXISTS idx_items_needs_you_covering
    ON items(owner_bot_id, last_activity_at, snoozed_until, others_last_event_id, acts_for_accounts)
    WHERE status = 'needs_you';
  CREATE INDEX IF NOT EXISTS idx_items_needs_you_snoozed
    ON items(owner_bot_id, snoozed_until, last_activity_at, others_last_event_id, acts_for_accounts)
    WHERE status = 'needs_you' AND snoozed_until IS NOT NULL;
`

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

/** Step 8: include acts_for_accounts in the Needs you covering indexes so scoped Needs you counts
 *  stay covering-index scans; additive and idempotent for files stamped by older builds. */
export const BOT_ITEMS_NEEDS_YOU_ACCOUNTS_INDEX_STEP: SqliteMigration = {
  raisesWriteFloor: false,
  sql: 'SELECT 1',
  apply: (db) => {
    if (!hasItemsAccountsColumn(db)) {
      db.exec(ITEMS_ACCOUNTS_COLUMN_SQL)
    }
    db.exec(`
      DROP INDEX IF EXISTS idx_items_needs_you_covering;
      DROP INDEX IF EXISTS idx_items_needs_you_snoozed;
      ${NEEDS_YOU_COVERING_INDEXES_SQL}
    `)
  }
}

/** Step 9: links to another item. Older builds skip a link kind they don't know, so they keep writing.
 *  SQLite changes a CHECK only by copying the table; opening the file puts its triggers back. */
export const BOT_ITEMS_ITEM_LINK_STEP: SqliteMigration = {
  raisesWriteFloor: false,
  sql: `
  CREATE TABLE item_links_copy AS SELECT item_uid, kind, ref, added_event FROM item_links;
  DROP TABLE item_links;
  CREATE TABLE item_links (
    item_uid TEXT NOT NULL,
    kind TEXT NOT NULL CHECK(kind IN ('dispatch','pr','url','file','automation','item')),
    ref TEXT NOT NULL,
    added_event INTEGER NOT NULL,
    PRIMARY KEY (item_uid, kind, ref)
  );
  INSERT INTO item_links SELECT item_uid, kind, ref, added_event FROM item_links_copy;
  DROP TABLE item_links_copy;
  CREATE INDEX idx_item_links_ref ON item_links(kind, ref);
  `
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
