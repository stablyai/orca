// Items In progress that nothing in this store moves on, for the batched digest a turn Orca starts
// carries (`readStoppedItem`, which also asks after their workers and reminders).
import type SyncDatabase from '../../sqlite/sync-database'
import { BOT_ITEM_USAGE_LIMIT_WAIT } from './bot-item-waiting-check-back'
import { peopleScope, type BotItemListQuery } from './bot-items-list-read'
import { itemRecordOf } from './bot-items-rows'
import type { BotItemRecord } from './bot-items-schema'

export type BotStoppedItemsScope = Pick<BotItemListQuery, 'botId' | 'actsForAccounts'>

export type BotStoppedItemsQuery = BotStoppedItemsScope & {
  chatIds: readonly string[]
  /** Stops to leave out, but for those of the items in `again`. */
  said: readonly number[]
  again: readonly string[]
  /** Dispatches and automations that look live: items linking one come last. */
  live: readonly string[]
  now: number
  /** Skip items with `last_activity_at` newer than this timestamp (recency cooldown). */
  staleBefore?: number
  limit: number
}

/** `stop` names this stop: the event that last put work behind the item, made it In progress from
 *  another status or gave it to the bot, written `at`. */
type BotStoppedItem = { item: BotItemRecord; stop: number; at: number }

const WORK_SQL = `owner_bot_id = ? AND status = 'working'`

/** The chats that hold any item In progress. */
export function readChatsWithWork(db: SyncDatabase, scope: BotStoppedItemsScope): string[] {
  const people = peopleScope(scope)
  return db
    .prepare(`SELECT DISTINCT chat_id FROM items WHERE ${WORK_SQL}${people.sql}`)
    .all(scope.botId, ...people.args)
    .map((row) => String(row.chat_id))
}

/** The longest stopped In progress items first, by when work was last put behind them. `+ref` looks
 *  through an item's own links; the index would try every live ref for each item. */
export function readStoppedItems(
  db: SyncDatabase,
  columns: string,
  query: BotStoppedItemsQuery
): BotStoppedItem[] {
  const people = peopleScope(query)
  const staleClause = query.staleBefore !== undefined ? ' AND last_activity_at <= ?' : ''
  const staleArgs = query.staleBefore !== undefined ? [query.staleBefore] : []
  return db
    .prepare(
      `WITH found AS MATERIALIZED (SELECT items.*, MAX(
           COALESCE((SELECT MAX(added_event) FROM item_links
             WHERE item_uid = items.uid AND kind IN ('dispatch', 'automation', 'item')), 0),
           (SELECT id FROM item_events WHERE item_uid = items.uid AND (kind IN ('made', 'reassigned')
             OR (kind = 'status' AND json_extract(data, '$.from') != 'working'))
             ORDER BY id DESC LIMIT 1)
         ) AS stop
         FROM items WHERE ${WORK_SQL}${people.sql}
           AND chat_id IN (SELECT value FROM json_each(?))
           AND (snoozed_until IS NULL OR snoozed_until <= ?)
           AND assignee_kind IS NOT 'owner'${staleClause}
           AND NOT EXISTS (SELECT 1 FROM bot_pr_watches
             WHERE item_uid = items.uid AND paused_reason IS NULL)
           AND NOT EXISTS (SELECT 1 FROM item_events WHERE id = items.wait_event
             AND json_extract(actor, '$.why') = '${BOT_ITEM_USAGE_LIMIT_WAIT}'))
       SELECT ${columns}, stop, (SELECT created_at FROM item_events WHERE id = stop) AS at
       FROM found AS items
       WHERE stop NOT IN (SELECT value FROM json_each(?))
         OR uid IN (SELECT value FROM json_each(?))
       ORDER BY EXISTS (SELECT 1 FROM item_links
           WHERE item_uid = items.uid AND kind IN ('dispatch', 'automation')
             AND +ref IN (SELECT value FROM json_each(?))), stop LIMIT ?`
    )
    .all(
      query.botId,
      ...people.args,
      JSON.stringify(query.chatIds),
      query.now,
      ...staleArgs,
      JSON.stringify(query.said),
      JSON.stringify(query.again),
      JSON.stringify(query.live),
      query.limit
    )
    .map((row) => ({ item: itemRecordOf(row), stop: Number(row.stop), at: Number(row.at) }))
}
