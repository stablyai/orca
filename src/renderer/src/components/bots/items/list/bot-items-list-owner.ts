// Who a list's rows belong to: one bot, or a group's members, each row acting on its own bot.
import type { Bot } from '#shared/bot-types'
import type { BotLiveWorkingRow } from '#shared/bots/items/bot-item-live-working'
import type { BotItem } from '#shared/bots/items/bot-items'
import type { BotNeedView } from '../../needs-you/use-bot-now'

/** A group's members' items in one list: each row acts on its own bot and shows its face. */
export type BotItemsListMembers = {
  /** Where the list keeps its folds. */
  foldKey: string
  botOf: (item: BotItem) => Bot
  /** Each live working row's bot, for its face in a group's merged list. */
  liveBotOf?: (row: BotLiveWorkingRow) => Bot | null
  /** Each bot's seen mark, for its rows' dots. */
  seenOf: (item: BotItem) => string
  /** Each ask's bot. */
  needBot: (need: BotNeedView) => Bot
  /** The chat a row names on its second line, for a row outside the chats the list is about. */
  placeOf: (item: BotItem) => string | null
  /** Which rows have that second line, without naming it; null when no row can. */
  placed?: ((item: BotItem) => boolean) | null
}

export type ListOwner = Omit<BotItemsListMembers, 'needBot' | 'liveBotOf'> & {
  needBot: Bot | BotItemsListMembers['needBot']
  liveBotOf: (row: BotLiveWorkingRow) => Bot | null
  /** Rows show their bot's face: the list is a group's. */
  faces: boolean
  /** The teammates a row names before its age; null for the owner's own and when the list marks none. */
  personOf: (item: BotItem) => string | null
}

const noPerson = (): null => null
const noLiveBot = (): null => null

export function listOwner(
  bot: Bot | BotItemsListMembers,
  seenEventId: string,
  personMark: ((item: BotItem) => string | null) | null = null
): ListOwner {
  const personOf = personMark ?? noPerson
  if ('botOf' in bot) {
    return { ...bot, liveBotOf: bot.liveBotOf ?? noLiveBot, faces: true, personOf }
  }
  return {
    foldKey: bot.id,
    botOf: () => bot,
    liveBotOf: () => bot,
    seenOf: () => seenEventId,
    needBot: bot,
    placeOf: () => null,
    faces: false,
    personOf
  }
}
