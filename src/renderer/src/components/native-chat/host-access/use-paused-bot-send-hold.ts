import { useTranslate } from '@/i18n/use-translate'
import { useBotForChat, type BotChatHome } from '@/lib/bots/workspaces/bot-workspace'
import { useAppStoreKeyWhen } from '@/store/use-app-store-keys'
import { chatPaneKey } from '#shared/agent-session/view/chat-pane-address'
import { reportsToCoordinator } from '#shared/orchestration/workers/dispatched-worker-attention'

/** Why Send waits in a paused bot's own chat, whose host refuses it; a worker in its home goes on. */
export function usePausedBotSendHold(home: BotChatHome | null, sessionId: string): string | null {
  const t = useTranslate()
  const bot = useBotForChat(home)
  const paused = bot?.paused === true
  const isWorker = useAppStoreKeyWhen(
    paused,
    'agentStatusByPaneKey',
    (rows) => reportsToCoordinator(rows.get(chatPaneKey(sessionId))?.orchestration),
    false
  )
  return paused && !isWorker
    ? t('automations.botPaused', '{{bot}} is paused', { bot: bot.name })
    : null
}
