import { createContext, useEffect, useMemo, useState } from 'react'
import { botUpdate } from '../../bots/core/bot-sheet-operations'
import { botChatsRead } from '../../bots/core/host-bots-operations'
import { failToast } from '../../components/feedback/fail-toast'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import type { MobileSessionGroups } from '../mobile-session-groups'

export type MobilePausedBot = { name: string; resume: () => void }

/** The paused bot whose own chat is open, so its Send waits. */
export const MobileBotPausedContext = createContext<MobilePausedBot | null>(null)

/** The paused bot the open chat is one of the own chats of; null for a worker's, which goes on, and
 *  while the computer is not connected. Its host is asked once per chat. */
export function useMobilePausedBot({
  connection: { client, connState },
  selection: { activeSessionTab: tab },
  bot: { routeBot },
  feedback: { showToast }
}: Pick<
  MobileSessionGroups,
  'connection' | 'selection' | 'bot' | 'feedback'
>): MobilePausedBot | null {
  const t = useMobileTranslation()
  const botId = connState === 'connected' && routeBot?.bot.paused ? routeBot.bot.id : null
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
  const paused = botId && matches ? routeBot : null
  return useMemo(
    () =>
      paused && client
        ? {
            name: paused.bot.name,
            resume: () =>
              void botUpdate
                .request(client, { botId: paused.bot.id, updates: { paused: false } })
                .then((reply) => paused.applyBot(botUpdate.interpret(reply).bot))
                .catch(() => failToast(showToast, t('bots.saveFailed', 'Couldn’t save')))
          }
        : null,
    [paused, client, showToast, t]
  )
}
