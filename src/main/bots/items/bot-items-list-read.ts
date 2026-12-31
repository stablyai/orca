// Bot item list filters and shared account scoping.
import { orWishes } from './bot-items-tables'
import type SyncDatabase from '../../sqlite/sync-database'
import { botItemPrRefOfUrl, type BotItemStatus } from '../../../shared/bots/items/bot-items'
import {
  getProvenWorkspaceReferenceIdentity,
  parseWorkspaceReferenceUrl
} from '#shared/workspace-attachments/workspace-reference-identity'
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
  /** Wishes too, whoever they are from: only for whoever may decide them. */
  wishes?: boolean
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
  /** Also when each item's status began; first page only. */
  withStatusEvents?: boolean
  limit: number
  /** The last row of the previous page. */
  cursor?: { at: number; number: number }
}

/** The list's people part: the owner's own (null), any of these teammates', or everyone's (absent). */
export function peopleScope({
  actsForAccounts: accounts,
  wishes
}: Pick<BotItemListQuery, 'actsForAccounts' | 'wishes'>): {
  sql: string
  args: string[]
} {
  // A wish is stored as the owner's own item.
  const plain = orWishes(wishes === true)
  if (!accounts) {
    return {
      sql: `${accounts === null ? ' AND items.acts_for_accounts IS NULL' : ''}${plain}`,
      args: []
    }
  }
  const theirs =
    'EXISTS (SELECT 1 FROM json_each(items.acts_for_accounts) WHERE value IN (SELECT value FROM json_each(?)))'
  return {
    sql: wishes ? ` AND (${theirs} OR items.wish IS NOT NULL)` : ` AND ${theirs}`,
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

/** Other stored URLs that name what this link does. */
export function readUrlsNaming(db: SyncDatabase, link: BotItemLinkInput): string[] {
  if (link.kind === 'pr') {
    return readPlainUrlsOfPr(db, link.ref)
  }
  return link.kind === 'url' ? readUrlsOfSameWork(db, link.ref) : []
}

/** Links kept as plain URLs that display as this PR; the display's own parser decides, so both agree. */
function readPlainUrlsOfPr(db: SyncDatabase, prRef: string): string[] {
  return db
    .prepare(
      `SELECT DISTINCT ref FROM item_links WHERE kind = 'url' AND ref LIKE 'http%github.com/%/pull/%'`
    )
    .all()
    .map((row) => String(row.ref))
    .filter((url) => botItemPrRefOfUrl(url) === prRef)
}

/** Links to the issue or review this URL opens. One of its comments, or a Linear title that changed
 *  since, gives the same issue another URL. */
function readUrlsOfSameWork(db: SyncDatabase, url: string): string[] {
  const work = workIdentityOfUrl(url)
  if (!work) {
    return []
  }
  return db
    .prepare(`SELECT DISTINCT ref FROM item_links WHERE kind = 'url'`)
    .all()
    .map((row) => String(row.ref))
    .filter((ref) => workIdentityOfUrl(ref) === work)
}

/** Undefined for a page that is no issue or review. */
function workIdentityOfUrl(url: string): string | undefined {
  try {
    return getProvenWorkspaceReferenceIdentity(parseWorkspaceReferenceUrl(url))
  } catch {
    return undefined
  }
}
