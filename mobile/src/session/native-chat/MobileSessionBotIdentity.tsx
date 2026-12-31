import { useCallback, useMemo, useState, type ReactNode } from 'react'
import type { MobileSessionGroups } from '../mobile-session-groups'
import {
  MobileNativeChatBotIdentityContext,
  MobileNativeChatBotWaitsContext,
  MobileNativeChatInBotChatContext
} from './mobile-native-chat-bot-identity'
import { waitHostRead } from '#shared/automations/automation-chat-row'
import {
  MobilePausedBotSendHoldContext,
  useMobilePausedBotSendHold
} from './use-mobile-paused-bot-send-hold'
import { useMobileBotChatIdentity } from './use-mobile-bot-chat-identity'
import {
  MobileSlackMirrorContext,
  useMobileSlackMirror
} from './slack-mirror/use-mobile-slack-mirror'
import { MobileSlackMirrorSheet } from './slack-mirror/MobileSlackMirrorSheet'

/** Gives the open chat its bot's identity: the route's bot, for the chat sessions it owns. */
export function MobileSessionBotIdentity({
  controller,
  children
}: {
  controller: Pick<MobileSessionGroups, 'connection' | 'selection' | 'bot'>
  children: ReactNode
}): React.JSX.Element {
  const { client, connState } = controller.connection
  const { routeBot } = controller.bot
  const tab = controller.selection.activeSessionTab
  const chatSessionId = tab?.type === 'agent-session' ? (tab.sessionId ?? null) : null
  const turnBot = useMobileBotChatIdentity(routeBot, client, connState, chatSessionId)
  const sendHeld = useMobilePausedBotSendHold(routeBot, client, chatSessionId, turnBot !== null)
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
    client,
    connState,
    chatSessionId,
    openSheet
  )
  return (
    <MobileNativeChatInBotChatContext.Provider value={routeBot !== null}>
      <MobileNativeChatBotIdentityContext.Provider value={turnBot}>
        <MobileNativeChatBotWaitsContext.Provider value={waits}>
          <MobileSlackMirrorContext.Provider value={slackMirror}>
            <MobilePausedBotSendHoldContext.Provider value={sendHeld}>
              {children}
            </MobilePausedBotSendHoldContext.Provider>
            <MobileSlackMirrorSheet
              mirror={slackMirror}
              open={sheetOpen && slackMirror !== null}
              onClose={() => setSheetOpen(false)}
            />
          </MobileSlackMirrorContext.Provider>
        </MobileNativeChatBotWaitsContext.Provider>
      </MobileNativeChatBotIdentityContext.Provider>
    </MobileNativeChatInBotChatContext.Provider>
  )
}
