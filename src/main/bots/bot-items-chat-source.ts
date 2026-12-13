// Where a bot item's chat came from, and the owning chat as the item view shows it.
import type { Bot } from '../../shared/bot-types'
import type { BotItem } from '../../shared/bots/bot-items'
import type { BotItemRecord, BotItemSource } from './bot-items-schema'
import type { BotItemsHostDeps } from './bot-items-runtime'

type ChatSourceDeps = Pick<BotItemsHostDeps, 'threadChats' | 'automationRunChats'>
type OwningChatDeps = Pick<BotItemsHostDeps, 'bots' | 'chatExists' | 'chatRoot' | 'chatTitle'>

function isHomeChat(
  bot: Pick<Bot, 'chatSessionId'> | undefined,
  chatId: string,
  root: (id: string) => string
): boolean {
  const home = bot?.chatSessionId
  return home ? root(home) === chatId : false
}

/** Where a chat came from: the bot's Home Chat, a connector thread, an automation run, a side chat. */
export function botItemChatSource(
  deps: ChatSourceDeps,
  bot: Pick<Bot, 'chatSessionId'>,
  chatId: string,
  root: (id: string) => string,
  title: string | null
): BotItemSource {
  if (isHomeChat(bot, chatId, root)) {
    return { kind: 'home', title: 'Home Chat' }
  }
  const thread = deps.threadChats().find((entry) => root(entry.sessionId) === chatId)
  if (thread) {
    return { kind: 'thread', title: thread.title || title }
  }
  if (deps.automationRunChats().some((sessionId) => root(sessionId) === chatId)) {
    return { kind: 'automation', title }
  }
  return { kind: 'chat', title }
}

/** The chat that owns an item, as the item view shows it. */
export function botItemOwningChat(
  deps: OwningChatDeps,
  { chatId: id, ownerBotId, source }: Pick<BotItemRecord, 'chatId' | 'ownerBotId' | 'source'>
): BotItem['chat'] {
  const gone = deps.chatExists(id) ? {} : { gone: true as const }
  const { kind, title } = currentSource(deps, ownerBotId, id, source)
  return { id, kind, title: deps.chatTitle(id) ?? title, ...gone }
}

/** `bot new-chat` leaves items made in the old Home Chat recording `home`; that chat is a plain
 *  chat now, so it goes by its own title, not "Home Chat". */
function currentSource(
  deps: Pick<OwningChatDeps, 'bots' | 'chatRoot'>,
  ownerBotId: string,
  chatId: string,
  source: BotItemSource
): BotItemSource {
  if (source.kind !== 'home') {
    return source
  }
  const owner = deps.bots().find((bot) => bot.id === ownerBotId)
  return isHomeChat(owner, chatId, deps.chatRoot) ? source : { kind: 'chat', title: null }
}
