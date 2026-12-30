import { useCallback, useRef, useEffect } from 'react'
import { Alert } from 'react-native'
import { chatPaneKey } from '../../../../src/shared/agent-session/view/chat-pane-address'
import { botSessionStart } from '../../bots/core/bot-sheet-operations'
import { botPlaceClient, useOpenBotHome } from '../../bots/chats/use-open-bot-home'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { triggerError } from '../../platform/haptics/haptics'
import { useRpcClientContext } from '../../transport/connection/client-context'
import type { HomeBotRow } from './home-bot-rows'

export type HomeSideChatBotRow = Extract<HomeBotRow, { kind: 'bot' }>

/** Bots a side chat can start with from Home: on a reachable computer, in Home's order (needs you, then latest activity). */
export function homeSideChatBots(rows: readonly HomeBotRow[]): HomeSideChatBotRow[] {
  return rows.filter((row): row is HomeSideChatBotRow => row.kind === 'bot' && !row.offline)
}

/** Starts a new side chat with a bot on its computer, as the bot's own + menu does, and opens it. */
export function useStartHomeBotSideChat(active: boolean): (row: HomeSideChatBotRow) => void {
  const t = useMobileTranslation()
  const clients = useRpcClientContext()
  const openBotHome = useOpenBotHome({ standalone: true })
  const pending = useRef<symbol | null>(null)
  useEffect(
    () => () => {
      pending.current = null
    },
    [active]
  )
  return useCallback(
    (row) => {
      if (!active || pending.current) {
        return
      }
      const request = Symbol()
      pending.current = request
      const paired = clients
        .getAllClients()
        .find((entry) => entry.hostId === row.pairedHostId)?.client
      const failed = () => {
        if (pending.current !== request) {
          return
        }
        pending.current = null
        triggerError()
        Alert.alert(t('bots.chatStartFailed', 'Couldn’t start the chat'))
      }
      if (!paired) {
        failed()
        return
      }
      const client = botPlaceClient(paired, row)
      void botSessionStart
        // A computer that dropped after its row drew fails now instead of holding every start.
        .request(client, { botId: row.bot.id }, { failWhenDisconnected: true })
        .then((reply) => {
          const { sessionId } = botSessionStart.interpret(reply)
          if (pending.current === request) {
            pending.current = null
            openBotHome(row, row.bot, { paneKey: chatPaneKey(sessionId) })
          }
        })
        .catch(failed)
    },
    [active, clients, openBotHome, t]
  )
}
