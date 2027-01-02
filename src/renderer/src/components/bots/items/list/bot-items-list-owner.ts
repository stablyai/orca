// Who a list's rows belong to: one bot, or a group's members, each row acting on its own bot.
import type { Bot } from '#shared/bot-types'
import { isBotItemUnseen, type BotItemReadMarks } from '#shared/bots/bot-item-groups'
import type { BotItem } from '#shared/bots/items/bot-items'
import type { BotNeedView } from '../../needs-you/use-bot-now'

/** A group's members' items in one list: each row acts on its own bot and shows its face. */
export type BotItemsListMembers = {
  /** Where the list keeps its folds. */
  foldKey: string
  botOf: (item: BotItem) => Bot
  /** Each bot's seen mark, for its rows' dots. */
  seenOf: (item: BotItem) => string
  /** Each ask's bot. */
  needBot: (need: BotNeedView) => Bot
  /** The chat a row names on its second line, for a row outside the chats the list is about. */
  placeOf: (item: BotItem) => string | null
  /** Which rows have that second line, without naming it; null when no row can. */
  placed?: ((item: BotItem) => boolean) | null
}

export type ListOwner = Omit<BotItemsListMembers, 'needBot' | 'seenOf'> & {
  /** Whether a row shows its dot, and counts as new while its group is folded. */
  isUnseen: (item: BotItem) => boolean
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
  readMarks?: BotItemReadMarks
): ListOwner {
  const personOf = personMark ?? noPerson
  if ('botOf' in bot) {
    const { seenOf, ...members } = bot
    return {
      ...members,
      isUnseen: (item) => isBotItemUnseen(item, seenOf(item), readMarks),
      faces: true,
      personOf
    }
  }
  return {
    foldKey: bot.id,
    botOf: () => bot,
    isUnseen: (item) => isBotItemUnseen(item, seenEventId, readMarks),
    needBot: bot,
    placeOf: () => null,
    faces: false,
    personOf
  }
}
