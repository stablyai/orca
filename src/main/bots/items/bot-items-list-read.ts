// Bot item list filters and shared account scoping.
import type SyncDatabase from '../../sqlite/sync-database'
import { botItemPrRefOfUrl, type BotItemStatus } from '../../../shared/bots/items/bot-items'
import {
  getProvenWorkspaceReferenceIdentity,
  getWorkspaceReferenceIdentifier,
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

/** The issue or review a URL opens; null for any other page. */
function workOfUrl(url: string): { id: string; identity: string } | null {
  try {
    const work = parseWorkspaceReferenceUrl(url)
    const identity = getProvenWorkspaceReferenceIdentity(work)
    const id = getWorkspaceReferenceIdentifier(work) ?? String(work.number)
    return identity ? { id, identity } : null
  } catch {
    return null
  }
}

/** Links to the issue or review this URL opens. One of its comments, or a Linear title that changed
 *  since, gives the same issue another URL. */
function readUrlsOfSameWork(db: SyncDatabase, url: string): string[] {
  const work = workOfUrl(url)
  if (!work) {
    return []
  }
  return db
    .prepare(`SELECT DISTINCT ref FROM item_links WHERE kind = 'url' AND ref LIKE ?`)
    .all(`%${work.id}%`)
    .map((row) => String(row.ref))
    .filter((ref) => workOfUrl(ref)?.identity === work.identity)
}
