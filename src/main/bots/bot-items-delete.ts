// Atomic deletion of closed bot items and monotonic item-number high-water tracking.
import type SyncDatabase from '../sqlite/sync-database'
import { isOpenBotItemStatus } from '../../shared/bots/bot-items'
import { BotItemError } from './bot-item-error'
import { hasKeptWaitingAsks } from './bot-item-waiting-ask-keep'
import type { BotItemRecord } from './bot-items-schema'

const hasNumberSeqByDb = new WeakMap<SyncDatabase, boolean>()

/** Creates the side table keeping the highest issued item number (no write-floor bump). */
export function ensureItemNumberSeq(db: SyncDatabase): void {
  db.exec(`CREATE TABLE IF NOT EXISTS item_number_seq (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    high_water INTEGER NOT NULL DEFAULT 0
  ) WITHOUT ROWID`)
  hasNumberSeqByDb.set(db, true)
}

function hasItemNumberSeq(db: SyncDatabase): boolean {
  const cached = hasNumberSeqByDb.get(db)
  if (cached !== undefined) {
    return cached
  }
  const exists = Boolean(
    db
      .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'item_number_seq'")
      .get()
  )
  hasNumberSeqByDb.set(db, exists)
  return exists
}

/** Highest item number issued in the store, staying monotonic after closed-item deletion. */
export function readNewestItemNumber(db: SyncDatabase): number {
  const newest = Number(db.prepare('SELECT MAX(number) AS newest FROM items').get()?.newest ?? 0)
  return Math.max(newest, itemNumberHighWater(db))
}

/** Highest item number preserved across deletions; 0 if the side table is absent or empty. */
export function itemNumberHighWater(db: SyncDatabase): number {
  if (!hasItemNumberSeq(db)) {
    return 0
  }
  const row = db.prepare('SELECT high_water FROM item_number_seq WHERE id = 1').get()
  return Number(row?.high_water ?? 0)
}

function raiseItemNumberHighWater(db: SyncDatabase, number: number): void {
  if (number > 0 && hasItemNumberSeq(db)) {
    db.prepare(
      `INSERT INTO item_number_seq (id, high_water) VALUES (1, ?)
       ON CONFLICT(id) DO UPDATE SET high_water = MAX(high_water, excluded.high_water)`
    ).run(number)
  }
}

/** Validates that every resolved item is closed, records the high-water number, and deletes all
 *  item rows and associated records within the caller's active SQLite transaction. */
export function deleteClosedBotItemsInTx(
  db: SyncDatabase,
  items: readonly BotItemRecord[]
): { deleted: { uid: string; ownerBotId: string }[] } {
  let maxNumber = 0
  for (const item of items) {
    if (isOpenBotItemStatus(item.status)) {
      throw new BotItemError('item_open', `Item ${item.number} is open; close it before deleting.`)
    }
    if (item.number > maxNumber) {
      maxNumber = item.number
    }
  }
  raiseItemNumberHighWater(db, maxNumber)
  const hasWaitingAsks = hasKeptWaitingAsks(db)
  const hasPrWatches = Boolean(
    db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'bot_pr_watches'").get()
  )
  const delLinks = db.prepare('DELETE FROM item_links WHERE item_uid = ?')
  const delEvents = db.prepare('DELETE FROM item_events WHERE item_uid = ?')
  const delWaitingAsks = hasWaitingAsks
    ? db.prepare('DELETE FROM item_waiting_asks WHERE item_uid = ?')
    : null
  const delPrWatches = hasPrWatches
    ? db.prepare('DELETE FROM bot_pr_watches WHERE item_uid = ?')
    : null
  const delItem = db.prepare('DELETE FROM items WHERE uid = ?')
  for (const item of items) {
    delLinks.run(item.uid)
    delEvents.run(item.uid)
    delWaitingAsks?.run(item.uid)
    delPrWatches?.run(item.uid)
    delItem.run(item.uid)
  }
  return { deleted: items.map(({ uid, ownerBotId }) => ({ uid, ownerBotId })) }
}
