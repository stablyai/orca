import { useEffect, useRef } from 'react'
import { ExternalLink, House, MessageSquare } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import type { Bot } from '../../../../../../shared/bot-types'
import type { BotItem } from '../../../../../../shared/bots/items/bot-items'
import { openBotItemChat } from '../opening/bot-item-chat-open'
import type { BotItemChatTarget } from '../opening/bot-item-chat-target'
import { useBotItemLinkOpened } from './bot-item-link-opened'

export function BotItemChatLink({
  bot,
  item,
  chat,
  title
}: {
  bot: Bot
  item: Pick<BotItem, 'uid' | 'chat'>
  chat: BotItemChatTarget
  title: string
}): React.JSX.Element {
  const t = useTranslate()
  const onLinkOpened = useBotItemLinkOpened()
  const opening = useRef<AbortController | null>(null)
  useEffect(() => () => opening.current?.abort(), [item.uid])
  const ChatIcon = chat.isHome ? House : MessageSquare
  return (
    <button
      type="button"
      disabled={!chat.sessionId}
      title={
        chat.gone && chat.sessionId
          ? t('bots.items.chatDeletedFallback', 'Original chat was deleted. Opens Home Chat.')
          : undefined
      }
      className="flex min-w-0 items-center gap-1.5 text-foreground hover:underline disabled:pointer-events-none disabled:text-muted-foreground"
      onClick={() => {
        if (!chat.sessionId) {
          return
        }
        const controller = new AbortController()
        opening.current = controller
        void openBotItemChat(bot, item, chat.sessionId, controller.signal, onLinkOpened)
      }}
    >
      <ChatIcon className="size-3 shrink-0 text-muted-foreground" />
      <span className="truncate">{title}</span>
      {chat.sessionId ? <ExternalLink className="size-3 shrink-0 text-muted-foreground" /> : null}
    </button>
  )
}
