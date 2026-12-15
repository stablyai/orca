// Atomic deletion of closed bot items and monotonic item-number high-water tracking.
import type SyncDatabase from '../sqlite/sync-database'
import type { SqliteMigration } from '../sqlite/sqlite-schema-write-floor'
import { isOpenBotItemStatus } from '../../shared/bots/bot-items'
import { BotItemError } from './bot-item-error'
import { hasKeptWaitingAsks } from './bot-item-waiting-ask-keep'
import type { BotItemRecord } from './bot-items-schema'

/** Step 9: monotonic item-number high-water table so deleted item numbers are never reused.
 *  Older builds allocate with MAX(number) + 1 without reading this table, so they open read-only. */
export const BOT_ITEMS_NUMBER_SEQ_STEP: SqliteMigration = {
  raisesWriteFloor: true,
  sql: `
  CREATE TABLE IF NOT EXISTS item_number_seq (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    high_water INTEGER NOT NULL DEFAULT 0
  ) WITHOUT ROWID;
  INSERT INTO item_number_seq (id, high_water)
  VALUES (1, COALESCE((SELECT MAX(number) FROM items), 0))
  ON CONFLICT(id) DO UPDATE SET high_water = MAX(high_water, excluded.high_water);
  `
}

/** Highest item number issued in the store, staying monotonic after closed-item deletion. */
export function readNewestItemNumber(db: SyncDatabase): number {
  const newest = Number(db.prepare('SELECT MAX(number) AS newest FROM items').get()?.newest ?? 0)
  return Math.max(newest, itemNumberHighWater(db))
}

/** Highest item number preserved across deletions. */
export function itemNumberHighWater(db: SyncDatabase): number {
  const row = db.prepare('SELECT high_water FROM item_number_seq WHERE id = 1').get()
  return Number(row?.high_water ?? 0)
}

function raiseItemNumberHighWater(db: SyncDatabase, number: number): void {
  if (number > 0) {
    db.prepare(
      `INSERT INTO item_number_seq (id, high_water) VALUES (1, ?)
       ON CONFLICT(id) DO UPDATE SET high_water = MAX(high_water, excluded.high_water)`
    ).run(number)
  }
}

/** Validates ownership and closed status, records the high-water number, and deletes all
 *  item rows and associated records within the caller's active SQLite transaction. */
export function deleteClosedBotItemsInTx(
  db: SyncDatabase,
  items: readonly BotItemRecord[],
  expectedOwnerBotId?: string
): { deleted: { uid: string; ownerBotId: string }[] } {
  let maxNumber = 0
  for (const item of items) {
    if (expectedOwnerBotId !== undefined && item.ownerBotId !== expectedOwnerBotId) {
      throw new BotItemError('not_found', `No item ${item.number}.`)
    }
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
