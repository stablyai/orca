import { useTranslate } from '@/i18n/use-translate'
import { useBotOwnChats } from '@/lib/bot-own-work'
import { chatPaneKey } from '#shared/agent-session/view/chat-pane-address'
import { useBotForChat, type BotChatHome } from '@/lib/bots/workspaces/bot-workspace'

/** Why Send waits in a paused bot's own chat, whose host refuses it. Only its Home and the side chats
 *  the host lists as its own: any other chat in its home may be a worker, which goes on. */
export function usePausedBotSendHold(home: BotChatHome | null, sessionId: string): string | null {
  const t = useTranslate()
  const bot = useBotForChat(home)
  const paused = bot?.paused ? bot : null
  const sideChats = useBotOwnChats(paused)
  return paused &&
    (paused.chatSessionId === sessionId ||
      sideChats?.some((chat) => chat.paneKey === chatPaneKey(sessionId)))
    ? t('automations.botPaused', '{{bot}} is paused', { bot: paused.name })
    : null
}
