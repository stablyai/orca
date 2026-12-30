import type {
  MobileSessionStateGroups,
  MobileSessionTabGroups,
  MobileSessionTerminalActionGroups
} from './mobile-session-groups'
import { useTerminalHostSettings } from '../terminal/preferences/use-terminal-host-settings'
import { useMobileSessionTerminalWebview } from '../terminal/session/use-mobile-session-terminal-webview'
import { useMobileSessionTerminalSendActions } from '../terminal/session/input-controls/use-mobile-session-terminal-send-actions'
import { useMobileSessionFileActions } from '../files/session-documents/use-mobile-session-file-actions'
import { useMobileSessionTerminalInput } from '../terminal/session/input-controls/use-mobile-session-terminal-input'
import { useMobileSessionAccessorySelection } from '../terminal/session/accessory-keys/use-mobile-session-accessory-selection'
import { useTerminalDockKeys } from '../terminal/session/accessory-keys/use-terminal-dock-keys'
import { useMobileSessionAttachments } from '../files/attachments/use-mobile-session-attachments'

/** Typing, pasting and attaching into the terminal in front. */
export function useMobileSessionTerminalActionGroups(
  groups: MobileSessionStateGroups & MobileSessionTabGroups
): MobileSessionTerminalActionGroups {
  const {
    route,
    screenLayout,
    connection,
    tabState,
    terminalState,
    terminalPreferences,
    documents,
    diffNotes,
    sheets,
    connectionRefs,
    panes,
    visiblePanes,
    streams,
    gestureQueues,
    selection,
    liveInput,
    deferredActions,
    hostFeatures,
    feedback,
    dictationControls,
    nativeChat,
    subscriptions,
    terminalSubscriber,
    streamDisplay,
    tabApplication,
    documentReaders,
    markdownActions,
    tabReconciliation,
    keyboardState,
    tabSwitching
  } = groups
  const hostSettings = useTerminalHostSettings({ connection })
  const terminalWebview = useMobileSessionTerminalWebview({
    route,
    connection,
    tabState,
    terminalState,
    terminalPreferences,
    documents,
    connectionRefs,
    panes,
    visiblePanes,
    streams,
    gestureQueues,
    selection,
    liveInput,
    nativeChat,
    subscriptions,
    terminalSubscriber,
    streamDisplay,
    tabApplication,
    tabReconciliation,
    documentReaders,
    keyboardState,
    tabSwitching,
    hostSettings
  })
  const terminalSend = useMobileSessionTerminalSendActions({
    connection,
    tabState,
    connectionRefs,
    streams,
    selection,
    liveInput,
    deferredActions,
    feedback,
    nativeChat,
    terminalWebview,
    hostSettings
  })
  const terminalInput = useMobileSessionTerminalInput({
    connection,
    connectionRefs,
    streams,
    gestureQueues,
    selection,
    liveInput,
    feedback,
    subscriptions,
    terminalSubscriber,
    tabReconciliation,
    terminalWebview
  })
  const fileActions = useMobileSessionFileActions({
    route,
    screenLayout,
    connection,
    tabState,
    streams,
    selection,
    liveInput,
    feedback,
    dictationControls,
    nativeChat,
    markdownActions,
    tabReconciliation,
    tabSwitching,
    terminalWebview,
    terminalInput
  })
  const accessorySelection = useMobileSessionAccessorySelection({
    route,
    connection,
    tabState,
    terminalState,
    connectionRefs,
    streams,
    selection,
    liveInput,
    deferredActions,
    feedback,
    subscriptions,
    terminalSend
  })
  // The key row and the input fields share held ctrl/alt/shift, and the Duo rail renders the row apart from the fields.
  const dockKeys = useTerminalDockKeys({
    activeHandle: tabState.activeHandle,
    sendInput: terminalSend.handleAccessoryKey
  })
  const attachments = useMobileSessionAttachments({
    route,
    connection,
    tabState,
    terminalState,
    diffNotes,
    sheets,
    connectionRefs,
    streams,
    selection,
    liveInput,
    hostFeatures,
    feedback,
    nativeChat,
    terminalWebview,
    accessorySelection
  })
  return {
    terminalWebview,
    terminalSend,
    terminalInput,
    fileActions,
    accessorySelection,
    attachments,
    hostSettings,
    dockKeys
  }
}
