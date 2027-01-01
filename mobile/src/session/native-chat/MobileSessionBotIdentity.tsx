import { useCallback, useMemo, useState, type ReactNode } from 'react'
import type { MobileSessionGroups } from '../mobile-session-groups'
import {
  MobileNativeChatBotIdentityContext,
  MobileNativeChatBotWaitsContext,
  MobileNativeChatInBotChatContext
} from './mobile-native-chat-bot-identity'
import { waitHostRead } from '#shared/automations/automation-chat-row'
import { useMobileBotChatIdentity } from './use-mobile-bot-chat-identity'
import {
  MobileSlackMirrorContext,
  useMobileSlackMirror
} from './slack-mirror/use-mobile-slack-mirror'
import { MobileSlackMirrorSheet } from './slack-mirror/MobileSlackMirrorSheet'
import { MobileBotHomeClearContext } from './composer/commands/mobile-bot-home-clear-context'

/** Gives the open chat its bot's identity: the route's bot, for the chat sessions it owns. */
export function MobileSessionBotIdentity({
  controller,
  children
}: {
  controller: Pick<MobileSessionGroups, 'route' | 'connection' | 'selection' | 'bot' | 'feedback'>
  children: ReactNode
}): React.JSX.Element {
  const { client, connState } = controller.connection
  const { routeBot, homeClear } = controller.bot
  const homeClearValue = useMemo(
    () => ({ state: homeClear.state, requestClear: homeClear.requestClear }),
    [homeClear.state, homeClear.requestClear]
  )
  const tab = controller.selection.activeSessionTab
  const chatSessionId = tab?.type === 'agent-session' ? (tab.sessionId ?? null) : null
  const turnBot = useMobileBotChatIdentity(routeBot, client, connState, chatSessionId)
  const activity = routeBot?.activity ?? null
  const turnBotId = turnBot?.botId ?? null
  const waits = useMemo(
    () => (turnBotId ? waitHostRead(turnBotId, activity) : null),
    [turnBotId, activity]
  )
  const [sheetOpen, setSheetOpen] = useState(false)
  const openSheet = useCallback(() => setSheetOpen(true), [])
  // Only a chat this bot owns can be its Slack thread's.
  const slackMirror = useMobileSlackMirror(
    turnBot ? (routeBot?.bot ?? null) : null,
    controller.route.hostId,
    client,
    connState,
    chatSessionId,
    openSheet
  )
  return (
    <MobileNativeChatInBotChatContext.Provider value={routeBot !== null}>
      <MobileNativeChatBotIdentityContext.Provider value={turnBot}>
        <MobileNativeChatBotWaitsContext.Provider value={waits}>
          <MobileBotHomeClearContext.Provider value={homeClearValue}>
            <MobileSlackMirrorContext.Provider value={slackMirror}>
              {children}
              <MobileSlackMirrorSheet
                mirror={slackMirror}
                open={sheetOpen && slackMirror !== null}
                onClose={() => setSheetOpen(false)}
                showChatToast={controller.feedback.showToast}
              />
            </MobileSlackMirrorContext.Provider>
          </MobileBotHomeClearContext.Provider>
        </MobileNativeChatBotWaitsContext.Provider>
      </MobileNativeChatBotIdentityContext.Provider>
    </MobileNativeChatInBotChatContext.Provider>
  )
}
