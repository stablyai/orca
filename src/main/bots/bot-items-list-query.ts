import type { BotRequestAsker } from '../../shared/bots/bot-acts-for'
import type { BotItemActor, BotItemLinkKind, BotItemStatus } from '../../shared/bots/bot-items'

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
  link?: { kind: BotItemLinkKind; ref: string }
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

export type BotItemClose = { actor: BotItemActor; actsFor: readonly BotRequestAsker[] | null }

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
