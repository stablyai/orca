// Items In progress or Waiting that nothing in this store moves on, for the line a turn Orca starts
// carries about one of them (`readStoppedItem`, which also asks after their workers and reminders).
import type SyncDatabase from '../../sqlite/sync-database'
import { BOT_ITEM_USAGE_LIMIT_WAIT } from './bot-item-usage-limit-why'
import { WAITS_FOR_ITEM_SQL } from './bot-item-waits-for-item'
import { peopleScope, type BotItemListQuery } from './bot-items-list-read'
import { itemRecordOf } from './bot-items-rows'
import type { BotItemRecord } from './bot-items-schema'

export type BotStoppedItemsScope = Pick<BotItemListQuery, 'botId' | 'actsForAccounts'>

export type BotStoppedItemsQuery = BotStoppedItemsScope & {
  chatIds: readonly string[]
  /** Stops to leave out, but for those of the items in `again`. */
  said: readonly number[]
  again: readonly string[]
  now: number
  limit: number
}

/** `stop` names this stop: the event that last put work behind the item, made it In progress or
 *  Waiting from another status or gave it to the bot, written `at`. */
export type BotStoppedItem = { item: BotItemRecord; stop: number; at: number }

const WORK_SQL = `owner_bot_id = ? AND status IN ('working', 'waiting')`

/** The chats that hold any item In progress or Waiting; none when a person made any of `events`, the
 *  changes a turn's mail tells of. */
export function readChatsWithWork(
  db: SyncDatabase,
  scope: BotStoppedItemsScope,
  events: readonly number[]
): string[] {
  const people = peopleScope(scope)
  return db
    .prepare(`SELECT DISTINCT chat_id FROM items WHERE ${WORK_SQL}${people.sql}
         AND NOT EXISTS (SELECT 1 FROM item_events WHERE id IN (SELECT value FROM json_each(?))
           AND json_extract(actor, '$.kind') = 'owner')`)
    .all(scope.botId, ...people.args, JSON.stringify(events))
    .map((row) => String(row.chat_id))
}

/** The longest stopped first, by when work was last put behind them. */
export function readStoppedItems(
  db: SyncDatabase,
  columns: string,
  query: BotStoppedItemsQuery
): BotStoppedItem[] {
  const people = peopleScope(query)
  return db
    .prepare(
      `SELECT ${columns}, stop, (SELECT created_at FROM item_events WHERE id = stop) AS at
       FROM (SELECT items.*, MAX(
           COALESCE((SELECT MAX(added_event) FROM item_links
             WHERE item_uid = items.uid AND kind IN ('dispatch', 'automation', 'item')), 0),
           (SELECT id FROM item_events WHERE item_uid = items.uid AND (kind IN ('made', 'reassigned')
             OR (kind = 'status' AND json_extract(data, '$.from') NOT IN ('working', 'waiting')))
             ORDER BY id DESC LIMIT 1)
         ) AS stop
         FROM items WHERE ${WORK_SQL}${people.sql}
           AND chat_id IN (SELECT value FROM json_each(?))
           AND (snoozed_until IS NULL OR snoozed_until <= ?)
           AND assignee_kind IS NOT 'owner'
           AND NOT ${WAITS_FOR_ITEM_SQL}
           AND NOT EXISTS (SELECT 1 FROM bot_pr_watches
             WHERE item_uid = items.uid AND paused_reason IS NULL)
           AND NOT EXISTS (SELECT 1 FROM item_events WHERE id = items.wait_event
             AND json_extract(actor, '$.why') = '${BOT_ITEM_USAGE_LIMIT_WAIT}')) AS items
       WHERE stop NOT IN (SELECT value FROM json_each(?))
         OR uid IN (SELECT value FROM json_each(?))
       ORDER BY stop LIMIT ?`
    )
    .all(
      query.botId,
      ...people.args,
      JSON.stringify(query.chatIds),
      query.now,
      JSON.stringify(query.said),
      JSON.stringify(query.again),
      query.limit
    )
    .map((row) => ({ item: itemRecordOf(row), stop: Number(row.stop), at: Number(row.at) }))
}
