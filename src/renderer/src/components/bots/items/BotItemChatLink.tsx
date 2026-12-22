import { useState } from 'react'
import { ExternalLink, House, MessageSquare } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import type { Bot } from '../../../../../shared/bot-types'
import { openBotSession } from '../bot-session-open'
import { resolveBotItemChatOpenTarget } from './bot-item-chat-open-target'
import type { BotItemChatTarget } from './bot-item-chat-target'
import { useBotItemLinkOpened } from './bot-item-link-opened'

export function BotItemChatLink({
  bot,
  chat,
  title
}: {
  bot: Bot
  chat: BotItemChatTarget
  title: string
}): React.JSX.Element {
  const t = useTranslate()
  const onLinkOpened = useBotItemLinkOpened()
  // Resolved at the click: the saved chat while it takes mail, else the bot's current Home Chat, as
  // item mail routes. Before the host answers (or when it does not), the saved chat opens.
  const [resolved, setResolved] = useState<BotItemChatTarget | null>(null)
  const ChatIcon = chat.isHome ? House : MessageSquare
  return (
    <button
      type="button"
      disabled={!chat.sessionId}
      title={
        chat.gone && chat.sessionId
          ? t('bots.items.chatDeletedFallback', 'Original chat was deleted. Opens Home Chat.')
          : resolved?.closedHome
            ? t('bots.items.chatClosedFallback', 'Original chat was closed. Opens Home Chat.')
            : undefined
      }
      className="flex min-w-0 items-center gap-1.5 text-foreground hover:underline disabled:pointer-events-none disabled:text-muted-foreground"
      onClick={() => {
        const saved = chat.sessionId
        if (!saved) {
          return
        }
        const open = (sessionId: string) => {
          openBotSession(bot, sessionId)
          onLinkOpened?.()
        }
        // A deleted chat already falls to Home; the others resolve at the click, as item mail routes.
        if (chat.gone) {
          open(saved)
          return
        }
        void resolveBotItemChatOpenTarget(bot, saved).then((target) => {
          setResolved(
            target ? { ...chat, sessionId: target.sessionId, closedHome: target.closedHome } : null
          )
          open(target?.sessionId ?? saved)
        })
      }}
    >
      <ChatIcon className="size-3 shrink-0 text-muted-foreground" />
      <span className="truncate">{title}</span>
      {chat.sessionId ? <ExternalLink className="size-3 shrink-0 text-muted-foreground" /> : null}
    </button>
  )
}
