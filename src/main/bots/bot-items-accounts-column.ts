import type SyncDatabase from '../sqlite/sync-database'

// Whose item it is: the teammates' Orca accounts (a JSON array) when a chat for them made it; NULL is
// the owner's, which every older row and every older build's insert reads as. Added at open, not as a
// step, so builds without write floors keep writing the file.
const ITEMS_ACCOUNTS_COLUMN_SQL = 'ALTER TABLE items ADD COLUMN acts_for_accounts TEXT'

/** Version 5 was a preview's step that only added the accounts column; builds without write floors
 *  open any file above 4 read-only. The column now comes at open, so such a file is a version-4 file. */
const PREVIEW_ACCOUNTS_VERSION = 5

/** Call once this build's steps have run. */
export function ensureItemsAccountsColumn(db: SyncDatabase): void {
  const has = db
    .prepare("SELECT 1 FROM pragma_table_info('items') WHERE name = 'acts_for_accounts'")
    .get()
  if (!has) {
    db.exec(ITEMS_ACCOUNTS_COLUMN_SQL)
  }
}

/** A preview's version-5 file goes back to 4, once; its column and rows stay. The next real step must
 *  skip 5 (a no-op step 5 before it), so a newer build's version 5 never reaches here. */
export function returnPreviewAccountsStep(db: SyncDatabase, knownSteps: number): void {
  if (knownSteps !== PREVIEW_ACCOUNTS_VERSION - 1) {
    return
  }
  // The preview's step left the column last; a newer build's own step 5 would add after it.
  const isPreviewFile = (): boolean =>
    Number(db.pragma('user_version', { simple: true })) === PREVIEW_ACCOUNTS_VERSION &&
    db.prepare("SELECT name FROM pragma_table_info('items') ORDER BY cid DESC LIMIT 1").get()
      ?.name === 'acts_for_accounts'
  if (!isPreviewFile()) {
    return
  }
  db.exec('BEGIN IMMEDIATE')
  try {
    if (isPreviewFile()) {
      db.exec(`PRAGMA user_version = ${PREVIEW_ACCOUNTS_VERSION - 1}`)
    }
    db.exec('COMMIT')
  } catch (error) {
    if (db.isTransaction) {
      db.exec('ROLLBACK')
    }
    throw error
  }
}
