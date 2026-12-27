// Bot item list filters and shared account scoping.
import {
  botItemEventId,
  botItemPrRefOfUrl,
  type BotItemStatus
} from '#shared/bots/items/bot-items'
import type { SqliteRow } from '../../sqlite/sqlite-statement'
import type SyncDatabase from '../../sqlite/sync-database'
import { itemRecordOf, optionalInteger } from './bot-items-rows'
import type { BotItemLinkInput } from './bot-items-input'

export type BotItemListQuery = {
  botId: string
  statuses: readonly BotItemStatus[]
  /** Only these chats' items, counts included. */
  chatIds?: readonly string[]
  /** Also include Home Chat handoffs originated from `chatIds` (`made_by.chatId`): group panel only. */
  viaHandoff?: boolean
  /** Only these people's items (`botItemListScope`): those acting for any of these teammates'
   *  accounts, or null for the owner's; absent: everyone's. */
  actsForAccounts?: readonly string[] | null
  /** Only items linking this: `item list --link`. */
  link?: BotItemLinkInput
  /** Only these items; the counts stay the whole scope's. */
  uids?: readonly string[]
  /** Default: newest change first (`desc`); `asc` reads oldest first. */
  order?: 'desc' | 'asc'
  /** Only items whose effective activity (last_activity_at and any snooze wake) is at or before this time. */
  activeAtMost?: number
  /** Skip the per-status count scan when the caller already has counts for the same scope. */
  skipCounts?: boolean
  /** Include the latest status event per item for idle reminders. */
  withStatusEvents?: boolean
  limit: number
  /** The last row of the previous page. */
  cursor?: { at: number; number: number }
}

export function botItemListProjection(columns: string, withStatusEvents = false) {
  if (!withStatusEvents) {
    return { columns, readItem: itemRecordOf, extra: {} }
  }
  const statusEvents: Record<number, string> = {}
  return {
    columns: `${columns}, (SELECT id FROM item_events WHERE item_uid = items.uid AND kind = 'status'
           ORDER BY id DESC LIMIT 1) AS status_event_id`,
    readItem(row: SqliteRow) {
      const item = itemRecordOf(row)
      // Items created In progress have no status event until they leave it.
      statusEvents[item.number] = botItemEventId(optionalInteger(row, 'status_event_id') ?? 0)
      return item
    },
    extra: { statusEvents }
  }
}

/** The list's people part: the owner's own (null), any of these teammates', or everyone's (absent). */
export function peopleScope(query: Pick<BotItemListQuery, 'actsForAccounts'>): {
  sql: string
  args: string[]
} {
  const accounts = query.actsForAccounts
  if (accounts === undefined) {
    return { sql: '', args: [] }
  }
  return accounts === null
    ? { sql: ' AND items.acts_for_accounts IS NULL', args: [] }
    : {
        sql: ' AND EXISTS (SELECT 1 FROM json_each(items.acts_for_accounts) WHERE value IN (SELECT value FROM json_each(?)))',
        args: [JSON.stringify(accounts)]
      }
}

/** Links kept as plain URLs that display as this PR; the display's own parser decides, so both agree. */
export function readPlainUrlsOfPr(db: SyncDatabase, prRef: string): string[] {
  return db
    .prepare(
      `SELECT DISTINCT ref FROM item_links WHERE kind = 'url' AND ref LIKE 'http%github.com/%/pull/%'`
    )
    .all()
    .map((row) => String(row.ref))
    .filter((url) => botItemPrRefOfUrl(url) === prRef)
}
