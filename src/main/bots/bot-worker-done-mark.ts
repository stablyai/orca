import type { BotController } from './core/bot-controller'
import { botOfSession } from './chats/bot-session-tabs'
import { markBotChatReported } from './bot-chat-report-mark'

type SessionLookup = Parameters<typeof botOfSession>[2]

/** A `worker_done` just sent from `chatId` is final for a bot's chat: remember it, so the chat can
 *  close when its turn ends. A rejected or suppressed report, other mail and chats outside a bot's
 *  home are not marked. */
export function noteBotWorkerDone(
  bots: Pick<BotController, 'list'>,
  caller: { orcaSessionId: string | null } | undefined,
  type: string | undefined,
  receipt: unknown,
  host?: SessionLookup
): void {
  const chatId = caller?.orcaSessionId
  if (type !== 'worker_done' || !chatId || !botOfSession(bots, chatId, host)) {
    return
  }
  const lifecycle =
    receipt && typeof receipt === 'object' && 'lifecycle' in receipt ? receipt.lifecycle : undefined
  const action =
    lifecycle && typeof lifecycle === 'object' && 'action' in lifecycle
      ? lifecycle.action
      : undefined
  if (action !== 'rejected' && action !== 'suppressed') {
    markBotChatReported(chatId)
  }
}
