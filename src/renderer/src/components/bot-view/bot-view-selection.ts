// What the Bots page shows on its right: an item, or one of a bot's chats (its Home chat, a side chat, a
// thread, a worker's chat) with what it waits on, what it last said, and a box to message it. Cards
// select it in place of leaving the page; the panel's Open in bot still goes there.
import { createContext, useContext } from 'react'
import type { Bot } from '../../../../shared/bot-types'

export type BotViewSelection =
  | {
      kind: 'item'
      key: string
      bot: Bot
      uid: string
      ownerBotId: string
      title: string
    }
  | {
      kind: 'session'
      key: string
      bot: Bot
      sessionId: string
      /** Which chat: Home Chat, a side chat's title, a thread, a worker's task. */
      place: string
      openInBot: () => void
    }

export type BotViewSelect = {
  selectedKey: string | null
  select: (selection: BotViewSelection) => void
}

export const BotViewSelectContext = createContext<BotViewSelect | null>(null)

/** True when the owner's bots run on more than one computer: each bot's card then names its own. */
export const BotViewShowsDevicesContext = createContext(false)

/** Null outside the Bots page, where cards keep opening the bot. */
export function useBotViewSelect(): BotViewSelect | null {
  return useContext(BotViewSelectContext)
}

export function botViewItemKey(bot: Bot, uid: string): string {
  return `item:${bot.hostId}/${bot.id}/${uid}`
}

export function botViewSessionKey(bot: Bot, sessionId: string): string {
  return `session:${bot.hostId}/${bot.id}/${sessionId}`
}

/** Opens one of the bot's chats on the page's right, or goes to it outside the page. */
export function useBotViewSessionOpener(bot: Bot): {
  open: (sessionId: string, place: string, openInBot: () => void) => () => void
  selected: (sessionId: string) => boolean
} {
  const select = useBotViewSelect()
  return {
    open: (sessionId, place, openInBot) =>
      select
        ? () =>
            select.select({
              kind: 'session',
              key: botViewSessionKey(bot, sessionId),
              bot,
              sessionId,
              place,
              openInBot
            })
        : openInBot,
    selected: (sessionId) => select?.selectedKey === botViewSessionKey(bot, sessionId)
  }
}

/** A bot's own card: its Home chat on the page's right, where a new ask is one line away. */
export function useBotViewHomeOpener(
  bot: Bot,
  homeChat: string,
  openInBot: () => void
): { open: () => void; selected: boolean } {
  const chats = useBotViewSessionOpener(bot)
  const sessionId = bot.chatSessionId
  return sessionId
    ? { open: chats.open(sessionId, homeChat, openInBot), selected: chats.selected(sessionId) }
    : { open: openInBot, selected: false }
}
