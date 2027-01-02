import { createContext, useContext, useEffect, useState } from 'react'
import { botChatsRead } from '../../bots/core/host-bots-operations'
import type { RouteBot } from '../../bots/panel/use-route-bot'
import type { MobileSessionGroups } from '../mobile-session-groups'

/** The paused or moving bot whose own chat is open, so its Send waits; 'moved' once another computer has it. */
export const MobileHeldBotContext = createContext<RouteBot['bot'] | 'moved' | null>(null)

/** What the open chat's bot holds back: Send, and once it has moved also what waits for a connection. */
export function useBotHold(): { botHeld: boolean; botMoved: boolean } {
  const bot = useContext(MobileHeldBotContext)
  return { botHeld: bot !== null, botMoved: bot === 'moved' }
}

/** The paused or moving bot the open chat is one of the own chats of; null for a worker's, which goes on, and
 *  while the computer is not connected. Its host is asked once per chat. */
export function useMobileHeldBot({
  connection: { client, connState },
  selection: { activeSessionTab: tab },
  bot: { routeBot }
}: Pick<MobileSessionGroups, 'connection' | 'selection' | 'bot'>): RouteBot | null {
  const bot = routeBot?.bot
  const isHeld = bot?.paused || bot?.movingTo
  const botId = connState === 'connected' && bot && isHeld ? bot.id : null
  const sessionId = tab?.type === 'agent-session' ? tab.sessionId : null
  const [own, setOwn] = useState<{ client: unknown; botId: string; sessionId: string } | null>(null)
  useEffect(() => {
    if (!client || !botId || !sessionId) {
      return
    }
    let current = true
    const params = { botId, callerSessionId: sessionId, excludeWorkers: true, all: true }
    void botChatsRead
      .request(client, params)
      .then((reply) => {
        const read = botChatsRead.interpret(reply)
        if (current && read.accepted && read.value.chats.some((chat) => chat.self)) {
          setOwn({ client, botId, sessionId })
        }
      })
      .catch(() => {}) // Send stays lit, and the host still refuses it.
    return () => {
      current = false
    }
  }, [client, botId, sessionId])
  const matches = own?.client === client && own?.botId === botId && own?.sessionId === sessionId
  return botId && matches ? routeBot : null
}
