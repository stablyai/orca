// Bot item list filters and shared account scoping.
import type { BotItemStopFact } from '../chats/bot-active-work'
import type SyncDatabase from '../../sqlite/sync-database'
import { botItemPrRefOfUrl, type BotItemStatus } from '../../../shared/bots/items/bot-items'
import {
  getProvenWorkspaceReferenceIdentity,
  parseWorkspaceReferenceUrl
} from '#shared/workspace-attachments/workspace-reference-identity'
import { BOT_ITEM_USAGE_LIMIT_WAIT } from './bot-item-usage-limit-why'
import { WAITS_FOR_OPEN_ITEM_SQL } from './bot-item-waits-for-item'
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
  /** Leave out items snoozed past this time, counts included. */
  awakeAt?: number
  /** Skip the per-status count scan when the caller already has counts for the same scope. */
  skipCounts?: boolean
  /** Also what each item's stop hangs on. */
  withStops?: boolean
  limit: number
  /** The last row of the previous page. */
  cursor?: { at: number; number: number }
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

export function readStopFacts(
  db: SyncDatabase,
  uids: readonly string[]
): Record<string, BotItemStopFact> {
  return Object.fromEntries(
    db
      .prepare(
        `SELECT facts.*, COALESCE(
           (SELECT created_at FROM item_events WHERE id = facts.since), made) AS at
         FROM (SELECT items.uid, items.created_at AS made,
           MAX(
             COALESCE((SELECT MAX(added_event) FROM item_links
               WHERE item_uid = items.uid AND kind IN ('dispatch', 'automation')), 0),
             COALESCE((SELECT id FROM item_events
               WHERE item_uid = items.uid AND kind = 'status'
                 AND json_extract(data, '$.from') NOT IN ('working', 'waiting')
               ORDER BY id DESC LIMIT 1), 0)
           ) AS since,
           EXISTS (SELECT 1 FROM bot_pr_watches
             WHERE item_uid = items.uid AND paused_reason IS NULL)
           OR EXISTS (SELECT 1 FROM item_events WHERE id = items.wait_event
             AND json_extract(actor, '$.why') = '${BOT_ITEM_USAGE_LIMIT_WAIT}')
           OR ${WAITS_FOR_OPEN_ITEM_SQL} AS orca_wakes
         FROM json_each(?) AS named CROSS JOIN items ON items.uid = named.value) AS facts`
      )
      .all(JSON.stringify(uids))
      .map((row) => [
        String(row.uid),
        {
          since: Number(row.since),
          at: Number(row.at),
          orcaWakes: Number(row.orca_wakes) === 1
        }
      ])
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
