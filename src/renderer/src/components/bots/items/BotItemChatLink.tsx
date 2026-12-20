import { ExternalLink, House, MessageSquare } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import type { Bot } from '../../../../../shared/bot-types'
import { openBotSession } from '../bot-session-open'
import type { BotItemChatTarget } from './bot-item-chat-target'
import { useBotItemLinkOpened } from './bot-item-link-opened'

export function useBotItemChatOpen(
  bot: Bot,
  chat: BotItemChatTarget
): {
  disabled: boolean
  title: string | undefined
  onClick: () => void
} {
  const t = useTranslate()
  const onLinkOpened = useBotItemLinkOpened()
  return {
    disabled: !chat.sessionId,
    title:
      chat.gone && chat.sessionId
        ? t('bots.items.chatDeletedFallback', 'Original chat was deleted. Opens Home Chat.')
        : undefined,
    onClick: () => {
      if (!chat.sessionId) {
        return
      }
      openBotSession(bot, chat.sessionId)
      onLinkOpened?.()
    }
  }
}

export function BotItemChatLink({
  bot,
  chat,
  title
}: {
  bot: Bot
  chat: BotItemChatTarget
  title: string
}): React.JSX.Element {
  const chatOpen = useBotItemChatOpen(bot, chat)
  const ChatIcon = chat.isHome ? House : MessageSquare
  return (
    <button
      type="button"
      disabled={chatOpen.disabled}
      title={chatOpen.title}
      className="flex min-w-0 items-center gap-1.5 text-foreground hover:underline disabled:pointer-events-none disabled:text-muted-foreground"
      onClick={chatOpen.onClick}
    >
      <ChatIcon className="size-3 shrink-0 text-muted-foreground" />
      <span className="truncate">{title}</span>
      {chat.sessionId ? <ExternalLink className="size-3 shrink-0 text-muted-foreground" /> : null}
    </button>
  )
}
