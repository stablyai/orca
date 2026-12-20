import { ExternalLink, House, MessageSquare } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import type { Bot } from '../../../../../shared/bot-types'
import { openBotSession } from '../bot-session-open'
import type { BotItemChatTarget } from './bot-item-chat-target'
import { useBotItemLinkOpened } from './bot-item-link-opened'

export function BotItemChatLink({
  bot,
  chat,
  title,
  plain = false
}: {
  bot: Bot
  chat: BotItemChatTarget
  title: string
  /** Text-only inline button for the sticky header; omits the leading/external icons. */
  plain?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const onLinkOpened = useBotItemLinkOpened()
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
      className={
        plain
          ? 'min-w-0 cursor-pointer truncate rounded-sm outline-none hover:text-foreground hover:underline focus-visible:ring-2 focus-visible:ring-ring/50 disabled:pointer-events-none disabled:cursor-default'
          : 'flex min-w-0 items-center gap-1.5 text-foreground hover:underline disabled:pointer-events-none disabled:text-muted-foreground'
      }
      onClick={() => {
        if (!chat.sessionId) {
          return
        }
        openBotSession(bot, chat.sessionId)
        onLinkOpened?.()
      }}
    >
      {plain ? (
        title
      ) : (
        <>
          <ChatIcon className="size-3 shrink-0 text-muted-foreground" />
          <span className="truncate">{title}</span>
          {chat.sessionId ? (
            <ExternalLink className="size-3 shrink-0 text-muted-foreground" />
          ) : null}
        </>
      )}
    </button>
  )
}
