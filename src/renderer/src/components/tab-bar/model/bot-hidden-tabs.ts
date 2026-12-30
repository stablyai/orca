// Partitions a bot workspace's top tab bar items into visible tabs and parked hidden tabs while
// preserving each hidden tab's pinned state and selecting a clean fallback when hiding the active tab.
import type { Bot } from '#shared/bot-types'
import { chatIsGoing, type BotChatTreeChat } from '#shared/bots/chat-tree/bot-chat-tree'
import { botChatOffersHide } from '#shared/bots/chats/bot-hidden-chats'
import { botHomeOfSession } from '#shared/bots/chats/bot-home-of'
import { isBotHomeTab } from '#shared/bots/chats/bot-home-tab'
import type { TabBarItem } from './tab-bar-item-model'

export type BotHiddenTabEntry = {
  item: Extract<TabBarItem, { type: 'agent-session' }>
  chatId: string
  title: string
  isPinned: boolean
  chat: BotChatTreeChat | null
}

export type BotTabHideControl = {
  chatId: string
  blockedReason: string | null
}

export type BotTabBarHiddenPartition = {
  visibleItems: TabBarItem[]
  hiddenItems: BotHiddenTabEntry[]
  hideControlByItemId: ReadonlyMap<string, BotTabHideControl>
}

export function partitionBotHiddenTabItems({
  orderedItems,
  pinnedHomeId,
  bot,
  sharedBot,
  treeChats,
  activeBlockedReason
}: {
  orderedItems: readonly TabBarItem[]
  pinnedHomeId: string | null
  bot: Pick<Bot, 'id' | 'hostId' | 'chatSessionId' | 'shares' | 'hiddenChats'> | null
  sharedBot: boolean
  /** Host chat tree when loaded; null falls back to `bot.hiddenChats` until the read lands. */
  treeChats: readonly BotChatTreeChat[] | null
  activeBlockedReason: string
}): BotTabBarHiddenPartition {
  if (!bot || sharedBot) {
    return {
      visibleItems: [...orderedItems],
      hiddenItems: [],
      hideControlByItemId: new Map()
    }
  }
  const chatBySession = new Map<string, BotChatTreeChat>()
  for (const chat of treeChats ?? []) {
    chatBySession.set(chat.chatId, chat)
    if (chat.liveSessionId) {
      chatBySession.set(chat.liveSessionId, chat)
    }
  }
  const visibleItems: TabBarItem[] = []
  const hiddenItems: BotHiddenTabEntry[] = []
  const hideControlByItemId = new Map<string, BotTabHideControl>()

  for (const item of orderedItems) {
    if (item.type !== 'agent-session') {
      visibleItems.push(item)
      continue
    }
    const isHome =
      item.id === pinnedHomeId ||
      isBotHomeTab(item.data, bot) ||
      botHomeOfSession(bot, item.data.entityId) !== null
    if (isHome) {
      visibleItems.push(item)
      continue
    }
    const treeChat = chatBySession.get(item.data.entityId) ?? null
    const chatId = treeChat?.chatId ?? item.data.entityId
    const isHidden = treeChat
      ? Boolean(treeChat.hidden)
      : Boolean(bot.hiddenChats && Object.hasOwn(bot.hiddenChats, chatId))

    if (isHidden) {
      hiddenItems.push({
        item,
        chatId,
        title: item.data.customLabel || treeChat?.title || item.data.label,
        isPinned: item.isPinned,
        chat: treeChat
      })
      continue
    }

    visibleItems.push(item)
    const offersHide = treeChat ? botChatOffersHide(treeChat) : true
    if (offersHide) {
      hideControlByItemId.set(item.id, {
        chatId,
        blockedReason: treeChat && chatIsGoing(treeChat) ? activeBlockedReason : null
      })
    }
  }

  return { visibleItems, hiddenItems, hideControlByItemId }
}

/** Chooses the tab to focus when the active tab is hidden: Home first, else nearest visible tab. */
export function pickFallbackVisibleTab(
  visibleItems: readonly TabBarItem[],
  pinnedHomeId: string | null,
  hidingItemId: string
): TabBarItem | null {
  const remaining = visibleItems.filter((item) => item.id !== hidingItemId)
  if (remaining.length === 0) {
    return null
  }
  if (pinnedHomeId) {
    const home = remaining.find((item) => item.id === pinnedHomeId)
    if (home) {
      return home
    }
  }
  return remaining[0] ?? null
}
