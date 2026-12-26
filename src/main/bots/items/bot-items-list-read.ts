// Bot item list filters and shared account scoping.
import { parseBotItemPrRef, type BotItemStatus } from '../../../shared/bots/items/bot-items'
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

/** Items holding a URL in any of the bound `[from, to]` ranges; ranges, unlike LIKE, seek the ref index. */
export const WWW_PR_LINKS = `SELECT item_links.item_uid FROM json_each(?) AS span CROSS JOIN item_links
  WHERE item_links.kind = 'url'
    AND item_links.ref BETWEEN json_extract(span.value, '$[0]') AND json_extract(span.value, '$[1]')`

/** The www.github.com URLs of a PR and its pages, which earlier versions stored verbatim. */
export function wwwPrUrlRanges(prRef: string): [from: string, to: string][] | null {
  const pr = parseBotItemPrRef(prRef)
  return (
    pr &&
    ['https', 'http'].flatMap((scheme) => {
      const url = `${scheme}://www.github.com/${pr.repo}/pull/${pr.number}`
      const pages = ['/', '?', '#'].map((mark): [string, string] => [
        `${url}${mark}`,
        `${url}${mark}\u{10ffff}`
      ])
      return [[url, url] satisfies [string, string], ...pages]
    })
  )
}
