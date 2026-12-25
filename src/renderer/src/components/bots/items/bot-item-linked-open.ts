import { useContext } from 'react'
import { ActivityItemLinkBotContext } from '@/components/native-chat/markdown/native-chat-markdown-item-links'
import { readBotGroups } from '@/lib/bot-group-catalog-snapshot'
import { isSameBot } from '@/lib/bot-hosts'
import { sayBotItemNotOpened } from '@/lib/bot-link-open-feedback'
import type { Bot } from '../../../../../shared/bot-types'
import type { BotItemLinkedItem } from '../../../../../shared/bots/bot-item-linked-item'
import { BotItemRoomContext } from './bot-item-link-context'
import { useBotItemLinkOpened } from './bot-item-link-opened'
import { openBotItemNumber, runBotItemLinkOpen, type BotItemLinkHome } from './bot-item-open'

/** Opens an item `bot`'s item links, as an item link in the chat beside it opens. */
export function useOpenLinkedBotItem(bot: Bot): (item: BotItemLinkedItem) => void {
  const activityBot = useContext(ActivityItemLinkBotContext)
  const room = useContext(BotItemRoomContext)
  const onLinkOpened = useBotItemLinkOpened()
  return ({ number }) => {
    // Numbers are per computer: a member on another one opens in its own panel, not the room's.
    const group =
      room?.hostId === bot.hostId && readBotGroups().find((entry) => isSameBot(entry, room))
    const home: BotItemLinkHome = group ? { bot: group, group: true } : { bot, group: false }
    const always = activityBot ?? (room && !group ? bot : undefined)
    void runBotItemLinkOpen([bot.hostId, bot.id, 'item', number], async (signal, openPage) =>
      sayBotItemNotOpened(
        await openBotItemNumber(home, number, openPage, { signal, always }),
        bot.hostId
      )
    )
    onLinkOpened?.()
  }
}
