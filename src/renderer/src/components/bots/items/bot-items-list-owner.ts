// Who a list's rows belong to: one bot, or a group's members, each row acting on its own bot.
import type { Bot } from '../../../../../shared/bot-types'
import type { BotItem } from '../../../../../shared/bots/bot-items'
import type { BotNeedView } from '../use-bot-now'
import type { BotItemLiveDot } from './bot-item-live-dot'

/** A group's members' items in one list: each row acts on its own bot and shows its face. */
export type BotItemsListMembers = {
  /** Where the list keeps its folds. */
  foldKey: string
  botOf: (item: BotItem) => Bot
  /** Each bot's seen mark as the list opened: the sort, and every row's dot but a live Needs you row's. */
  seenOf: (item: BotItem) => string
  /** A live Needs you row's dot as its bot's read state is now; null where it keeps the mark it opened with. */
  liveDotOf?: (item: BotItem) => boolean | null
  /** Each ask's bot. */
  needBot: (need: BotNeedView) => Bot
  /** The chat a row names on its second line, for a row outside the chats the list is about. */
  placeOf: (item: BotItem) => string | null
  /** Which rows have that second line, without naming it; null when no row can. */
  placed?: ((item: BotItem) => boolean) | null
}

export type ListOwner = Omit<BotItemsListMembers, 'needBot'> & {
  needBot: Bot | BotItemsListMembers['needBot']
  /** Rows show their bot's face: the list is a group's. */
  faces: boolean
  /** The teammates a row names before its age; null for the owner's own and when the list marks none. */
  personOf: (item: BotItem) => string | null
}

const noPerson = (): null => null

export function listOwner(
  bot: Bot | BotItemsListMembers,
  seenEventId: string,
  personMark: ((item: BotItem) => string | null) | null = null,
  liveDot: BotItemLiveDot | null = null
): ListOwner {
  const personOf = personMark ?? noPerson
  if ('botOf' in bot) {
    return { ...bot, faces: true, personOf }
  }
  return {
    foldKey: bot.id,
    botOf: () => bot,
    seenOf: () => seenEventId,
    liveDotOf: liveDot ?? undefined,
    needBot: bot,
    placeOf: () => null,
    faces: false,
    personOf
  }
}
