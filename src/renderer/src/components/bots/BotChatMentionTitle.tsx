import { useCallback, type ReactNode } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { useBots, useBotsEnabled } from '@/lib/bot-catalog'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { botChatIdLabel } from '../../../../shared/bots/bot-mention-context'
import { HOME_CHAT_TITLE } from '../../../../shared/bots/bot-chat-tree-homes'
import { BOT_HOME_NAME } from '../../../../shared/bots/bot-home-of'
import { useBotChatTree } from './use-bot-chat-tree'

/** A sent chat pick's title as the bot's chat list on its host reads now, by id: a renamed chat shows
 *  its new title; one the list doesn't have shows by its id. */
function BotChatMentionTitle({
  hostId,
  botId,
  chatId
}: {
  hostId: ExecutionHostId | null
  botId: string
  chatId: string
}): React.JSX.Element {
  const t = useTranslate()
  const bots = useBots(useBotsEnabled() && hostId !== null)
  const bot = bots.find((entry) => entry.hostId === hostId && entry.id === botId) ?? null
  const chat = useBotChatTree(bot).chats.find((entry) => entry.chatId === chatId)
  if (!chat) {
    return <>{botChatIdLabel(chatId)}</>
  }
  // Home Chat's stored default title is English data; preserve custom/person-qualified titles.
  return (
    <>
      {chat.origin === 'home' &&
      (!chat.title || chat.title === HOME_CHAT_TITLE || chat.title === BOT_HOME_NAME)
        ? t('bots.chats.home', 'Home Chat')
        : chat.title || t('bots.chats.untitled', 'New chat')}
    </>
  )
}

/** Renders a sent chat pick's title, read from the bots on the computer the chat's agent runs on. */
export function useBotChatMentionTitle(
  hostId: ExecutionHostId | null
): (botId: string, chatId: string) => ReactNode {
  return useCallback(
    (botId: string, chatId: string) => (
      <BotChatMentionTitle hostId={hostId} botId={botId} chatId={chatId} />
    ),
    [hostId]
  )
}
