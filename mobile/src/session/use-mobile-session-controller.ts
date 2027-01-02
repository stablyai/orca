import { useState } from 'react'
import { useMobileSessionFoundation } from './use-mobile-session-foundation'
import { useMobileSessionScreenState } from './use-mobile-session-screen-state'
import { useSessionConnectionRefs } from './use-session-connection-refs'
import { useSessionSelection } from './tabs/use-session-selection'
import { useTerminalPanes } from '../terminal/session/pane-layout/use-terminal-panes'
import { useTerminalStreamRecords } from '../terminal/session/streaming/use-terminal-stream-records'
import { useMobileTerminalInventoryRecoveryBridge } from '../terminal/session/inventory/use-mobile-terminal-inventory-recovery'
import { TerminalGestureQueues } from '../terminal/session/input-controls/terminal-gesture-queues'
import { useSessionLiveInput } from '../terminal/session/input-controls/use-session-live-input'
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
  const connectionRefs = useSessionConnectionRefs(connection)
  const streams = useTerminalStreamRecords()
  const panes = useTerminalPanes({ tabState, terminalState })
  const [gestureQueues] = useState(() => new TerminalGestureQueues())
  const selection = useSessionSelection(tabState)
  const inventoryRecovery = useMobileTerminalInventoryRecoveryBridge(route)
  const liveInput = useSessionLiveInput({
    route,
    connection,
    tabState,
    liveInputDraft,
    streams,
    selection
  })
  const { hostFeatures, feedback } = useMobileSessionFeedbackCapabilities({
    route,
    tabState,
    documents,
    creation,
    toastState,
    connectionRefs,
    selection,
    liveInput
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
    connectionRefs,
    panes,
    visiblePanes,
    streams,
    gestureQueues,
    selection,
    liveInput,
    inventoryRecovery,
    hostFeatures,
    feedback,
    dictationControls,
    nativeChat,
    subscriptions
  }
  const tabs = useMobileSessionTabGroups(state)
  const actions = useMobileSessionActionGroups({ ...state, ...tabs }, itemLink.access)
  return { ...state, ...tabs, ...actions }
}
