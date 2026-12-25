// Where each item's `made` event says it came from: its request, and the item `--from-item` named.
import type { BotItemOrigin } from '../../shared/bots/bot-item-origin'
import type { SqliteRow } from '../sqlite/sqlite-statement'
import { json, originOf, text } from './bot-items-rows'

export type BotItemMadeFacts = {
  /** The request each item was made for; none for items made before Orca recorded it. */
  origins: Record<string, BotItemOrigin>
  fromItems: Record<string, { uid: string }>
}

/** Seeks each item's first event on its own index, so later comments never grow the read. */
export const BOT_ITEM_MADE_FACTS_SQL = `SELECT item_uid, json_extract(data, '$.origin') AS origin,
   json_extract(data, '$.fromItem.uid') AS from_item FROM item_events
  WHERE id IN (SELECT (SELECT id FROM item_events WHERE item_uid = named.value
    ORDER BY id LIMIT 1) FROM json_each(?) AS named)`

export function botItemMadeFactsOf(rows: readonly SqliteRow[]): BotItemMadeFacts {
  const origins: BotItemMadeFacts['origins'] = {}
  const fromItems: BotItemMadeFacts['fromItems'] = {}
  for (const row of rows) {
    const uid = text(row, 'item_uid')
    const origin = originOf(json(row, 'origin'))
    if (origin) {
      origins[uid] = origin
    }
    if (typeof row.from_item === 'string' && row.from_item) {
      fromItems[uid] = { uid: row.from_item }
    }
  }
  return { origins, fromItems }
}
