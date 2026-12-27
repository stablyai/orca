// The bot's items as its Items tab reads them, for the item switcher of one of its chats.
import { useMemo } from 'react'
import { useBotForChat } from '@/lib/bots/workspaces/bot-workspace'
import { useBotItems } from '@/components/bots/items/list/use-bot-items'
import type { Bot } from '#shared/bot-types'
import { botItemStaleDays } from '#shared/bots/bot-item-groups'
import { useNativeChatVisualOwner } from '@/lib/agent-session/tab-identity/native-chat-visual-owner'
import type { NativeChatBotItemList } from './native-chat-bot-chat-items'

export type NativeChatBotItemsRead = {
  bot: Bot | null
  sessionId: string | null
  list: NativeChatBotItemList | null
  /** Nothing could be read; null once something was. */
  retry: (() => void) | null
}

export function useNativeChatBotItemsRead(enabled: boolean): NativeChatBotItemsRead {
  const owner = useNativeChatVisualOwner()
  const bot = useBotForChat(owner)
  const { read, state, retry } = useBotItems(enabled ? bot : null)
  const botId = bot?.id ?? null
  const staleDays = botItemStaleDays(bot?.itemsStale)
  const list = useMemo(
    () =>
      enabled && read && botId
        ? { botId, items: read.items, seenEventId: read.seenEventId, staleDays }
        : null,
    [enabled, read, botId, staleDays]
  )
  return {
    bot,
    sessionId: owner?.sessionId ?? null,
    list,
    retry: state === 'failed' && !read ? retry : null
  }
}
