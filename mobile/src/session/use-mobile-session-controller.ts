import { useMarkViewedAgentRead } from './tabs/use-mark-viewed-agent-read'
import { useMobileSessionFoundation } from './use-mobile-session-foundation'
import { useMobileSessionScreenState } from './use-mobile-session-screen-state'
import { useMobileSessionTerminalRuntime } from '../terminal/session/use-mobile-session-terminal-runtime'
import { useMobileSessionFeedbackCapabilities } from './use-mobile-session-feedback-capabilities'
import { useMobileSessionNativeChatDictation } from './use-mobile-session-native-chat-dictation'
import { useMobileSessionItemLink } from './use-mobile-session-item-link'
import type { MobileSessionGroups } from './mobile-session-groups'
import { useMobileSessionTabGroups } from './use-mobile-session-tab-groups'
import { useMobileSessionActionGroups } from './use-mobile-session-action-groups'

export function useMobileSessionController(): MobileSessionGroups {
  const { route, connection, workspace, screenLayout } = useMobileSessionFoundation()
  const {
    tabState,
    terminalState,
    terminalPreferences,
    keyPreferences,
    documents,
    diffNotes,
    creation,
    sheets,
    dictationSettings,
    toastState,
    liveInputDraft
  } = useMobileSessionScreenState({ route })
  const {
    paneTerminalHandles,
    hostDetails,
    connectionRefs,
    panes,
    streams,
    gestureQueues,
    selection,
    liveInput,
    inventoryRecovery,
    markdownSaves,
    deferredActions
  } = useMobileSessionTerminalRuntime({
    route,
    connection,
    tabState,
    terminalState,
    liveInputDraft
  })
  const { hostFeatures, feedback } = useMobileSessionFeedbackCapabilities({
    route,
    connection,
    tabState,
    documents,
    creation,
    toastState,
    connectionRefs,
    selection,
    liveInput,
    deferredActions
  })
  const sendLiveTerminalInput = (handle: string, bytes: string) =>
    liveInput.sendLiveTerminalInputRef.current(handle, bytes)
  const itemLink = useMobileSessionItemLink(feedback.showToast)
  const { visiblePanes, nativeChat, dictationControls, subscriptions } =
    useMobileSessionNativeChatDictation(
      {
        route,
        connection,
        tabState,
        terminalState,
        diffNotes,
        sheets,
        dictationSettings,
        connectionRefs,
        panes,
        streams,
        selection,
        liveInput,
        hostFeatures,
        feedback
      },
      paneTerminalHandles,
      sendLiveTerminalInput,
      itemLink
    )
  const state = {
    route,
    connection,
    workspace,
    screenLayout,
    tabState,
    terminalState,
    terminalPreferences,
    keyPreferences,
    documents,
    diffNotes,
    creation,
    sheets,
    dictationSettings,
    toastState,
    liveInputDraft,
    hostDetails,
    connectionRefs,
    panes,
    visiblePanes,
    streams,
    gestureQueues,
    selection,
    liveInput,
    inventoryRecovery,
    markdownSaves,
    deferredActions,
    hostFeatures,
    feedback,
    dictationControls,
    nativeChat,
    subscriptions
  }
  const tabs = useMobileSessionTabGroups(state)
  const actions = useMobileSessionActionGroups({ ...state, ...tabs }, itemLink.access)
  useMarkViewedAgentRead(
    connection.client,
    connection.connState,
    actions.bot.coverBot ? null : selection.activeSessionTab
  )
  return { ...state, ...tabs, ...actions }
}
