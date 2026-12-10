import { useLayoutEffect } from 'react'
import { useRouteShown } from '../navigation/route-shown'
import { useMobileSessionItemLink } from './use-mobile-session-item-link'
import { useMobileSessionSubagentLink } from './use-mobile-session-subagent-link'
import { useMobileStructuredSessionOpening } from './use-mobile-structured-session-opening'
import { useNotificationPaneNavigation } from './tabs/use-notification-pane-navigation'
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
    feedbackCapabilities.sendLiveTerminalInputRef.current(handle, bytes)
  const itemLink = useMobileSessionItemLink(feedbackCapabilities.showToast)
  const subagentLink = useMobileSessionSubagentLink(feedbackCapabilities.showToast)
  const nativeChatDictation = Object.assign(
    feedbackCapabilities,
    useMobileSessionNativeChatDictation(
      feedbackCapabilities,
      sendLiveTerminalInput,
      itemLink,
      subagentLink
    )
  )
  // Chat covers a split, so only its own terminal stays visible; this is the ref's one writer per commit.
  if (nativeChatDictation.showNativeChat) {
    nativeChatDictation.visibleTerminalHandles = nativeChatDictation.activeHandle
      ? [nativeChatDictation.activeHandle]
      : []
  }
  const tabs = useMobileSessionTabGroups(state)
  const actions = useMobileSessionActionGroups({ ...state, ...tabs }, itemLink.access)
  return { ...state, ...tabs, ...actions }
}
