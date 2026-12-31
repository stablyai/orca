import { createContext, useEffect, useState } from 'react'
import { chatPaneKey } from '#shared/agent-session/view/chat-pane-address'
import { botOwnChatsRead } from '../../bots/core/host-bots-operations'
import type { RouteBot } from '../../bots/panel/use-route-bot'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'

/** Whether Send waits because the open chat's bot is paused and its host refuses a send. */
export const MobilePausedBotSendHoldContext = createContext(false)

/** `owned`: the chat is the bot's Home or a linked thread. A side chat is asked for, as any other chat
 *  in the bot's home may be a worker, which goes on. */
export function useMobilePausedBotSendHold(
  routeBot: RouteBot | null,
  client: RpcClient | null,
  sessionId: string | null,
  owned: boolean
): boolean {
  const botId = routeBot?.bot.paused ? routeBot.bot.id : null
  const paneKey = botId && sessionId && !owned ? chatPaneKey(sessionId) : null
  const [sideChat, setSideChat] = useState<string | null>(null)
  useEffect(() => {
    if (!client || !botId || !paneKey) {
      return
    }
    void botOwnChatsRead
      .request(client, { botIds: [botId] })
      .then((reply) => {
        const read = botOwnChatsRead.interpret(reply)
        // A late answer names its own chat, so it holds no other.
        if (read.accepted && read.value.chats[botId]?.some((c) => c.paneKey === paneKey)) {
          setSideChat(paneKey)
        }
      })
      .catch(() => {}) // Send stays lit, and the host still refuses it.
  }, [client, botId, paneKey, routeBot?.reads])
  return botId !== null && (owned || (paneKey !== null && sideChat === paneKey))
}
