import { createContext, useContext, useEffect, useMemo, useState } from 'react'
import { botUpdate } from '../../bots/core/bot-sheet-operations'
import { botChatsRead } from '../../bots/core/host-bots-operations'
import { failToast } from '../../components/feedback/fail-toast'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import type { MobileSessionGroups } from '../mobile-session-groups'

export type MobileHeldBot =
  | { state: 'paused'; name: string; resume: () => void }
  | { state: 'moving'; name: string; computer: string }
  /** Another computer has it. */
  | { state: 'moved' }

/** The bot whose own chat is open while it takes no messages here, so its Send waits. */
export const MobileHeldBotContext = createContext<MobileHeldBot | null>(null)

/** What the open chat's bot holds back: Send, and once it has moved also what waits for a connection. */
export function useBotHold(): { botHeld: boolean; botMoved: boolean } {
  const bot = useContext(MobileHeldBotContext)
  return { botHeld: bot !== null, botMoved: bot?.state === 'moved' }
}

/** The paused or moving bot the open chat is one of the own chats of; null for a worker's, which goes on, and
 *  while the computer is not connected. Its host is asked once per chat. */
export function useMobileHeldBot({
  connection: { client, connState },
  selection: { activeSessionTab: tab },
  bot: { routeBot, botMoved },
  feedback: { showToast }
}: Pick<
  MobileSessionGroups,
  'connection' | 'selection' | 'bot' | 'feedback'
>): MobileHeldBot | null {
  const t = useMobileTranslation()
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
  const held = botId && matches ? routeBot : null
  return useMemo(() => {
    if (botMoved) {
      return { state: 'moved' }
    }
    if (!held || !client) {
      return null
    }
    const { id, name, movingTo } = held.bot
    return movingTo
      ? { state: 'moving', name, computer: movingTo }
      : {
          state: 'paused',
          name,
          resume: () =>
            void botUpdate
              .request(client, { botId: id, updates: { paused: false } })
              .then((reply) => held.applyBot(botUpdate.interpret(reply).bot))
              .catch(() => failToast(showToast, t('bots.saveFailed', 'Couldn’t save')))
        }
  }, [botMoved, held, client, showToast, t])
}
