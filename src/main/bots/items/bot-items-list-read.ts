// Bot item list filters and shared account scoping.
import type SyncDatabase from '../../sqlite/sync-database'
import { botItemPrRefOfUrl, type BotItemStatus } from '../../../shared/bots/items/bot-items'
import type { BotItemLinkInput } from './bot-items-input'
import { BOT_ITEM_RECENT_EVENTS, type BotItemRecentComments } from './bot-item-activity-note'
import { eventRecordOf } from './bot-items-rows'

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
  /** Exclude snoozed rows before paging the open items shown in a turn. */
  unsnoozedAt?: number
  /** Skip the per-status count scan when the caller already has counts for the same scope. */
  skipCounts?: boolean
  /** Also when each item's status began; first page only. */
  withStatusEvents?: boolean
  /** Include recent comment authors and times for this many items on the first page. */
  recentCommentItems?: number
  limit: number
  /** The last row of the previous page. */
  cursor?: { at: number; number: number }
}

/** Only the owner's latest comment and a subsequent comment by this bot, within a bounded window. */
export function readRecentItemComments(
  db: SyncDatabase,
  botId: string,
  uids: readonly string[]
): BotItemRecentComments {
  const comments: BotItemRecentComments = Object.create(null)
  if (!uids.length) {
    return comments
  }
  const rows = db
    .prepare(
      `SELECT e.id, item_uid, kind, actor, created_at FROM json_each(?) AS named CROSS JOIN item_events AS e
       WHERE e.id IN (SELECT id FROM item_events WHERE item_uid = named.value ORDER BY id DESC LIMIT ?)
         AND e.kind IN ('commented', 'reassigned')
       ORDER BY e.id`
    )
    .all(JSON.stringify(uids), BOT_ITEM_RECENT_EVENTS)
  for (const row of rows) {
    const { itemUid, id, kind, actor, createdAt: at } = eventRecordOf(row)
    if (kind === 'reassigned') {
      delete comments[itemUid]
    } else if (actor.kind === 'owner' && !actor.person) {
      comments[itemUid] = { owner: { id, at } }
    } else if (actor.kind === 'bot' && actor.botId === botId && comments[itemUid]) {
      comments[itemUid].bot = { id, at }
    }
  }
  return comments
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

/** Each item's newest status event, by uid; none for an item still in the status it was added with. */
export function readStatusEvents(
  db: SyncDatabase,
  uids: readonly string[]
): Record<string, number> {
  return Object.fromEntries(
    db
      .prepare(
        `SELECT named.value AS uid, (SELECT id FROM item_events
           WHERE item_uid = named.value AND kind = 'status' ORDER BY id DESC LIMIT 1) AS id
         FROM json_each(?) AS named`
      )
      .all(JSON.stringify(uids))
      .flatMap((row) => (row.id === null ? [] : [[String(row.uid), Number(row.id)]]))
  )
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
