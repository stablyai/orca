import { useEffect, useRef } from 'react'
import type { Bot } from '../../../../../../shared/bot-types'
import type { BotItem } from '../../../../../../shared/bots/items/bot-items'
import { openBotItemChat } from './bot-item-chat-open'
import type { BotItemChatTarget } from './bot-item-chat-target'
import { useBotItemLinkOpened } from '../links/bot-item-link-opened'

/** Opens the item's chat; null when it has none to open. */
export function useOpenBotItemChat(
  bot: Bot,
  item: Pick<BotItem, 'uid' | 'chat'>,
  { sessionId }: BotItemChatTarget
): (() => void) | null {
  const onLinkOpened = useBotItemLinkOpened()
  const opening = useRef<AbortController | null>(null)
  useEffect(() => () => opening.current?.abort(), [item.uid])
  if (!sessionId) {
    return null
  }
  return () => {
    const controller = new AbortController()
    opening.current = controller
    void openBotItemChat(bot, item, sessionId, controller.signal, onLinkOpened)
  }
}
