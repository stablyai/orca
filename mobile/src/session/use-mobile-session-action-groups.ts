import { useTerminalHostSettings } from '../terminal/preferences/use-terminal-host-settings'
import type {
  MobileSessionActionGroups,
  MobileSessionStateGroups,
  MobileSessionTabGroups
} from './mobile-session-groups'
import type { MobileSessionItemLink } from './mobile-session-item-target'
import { useMobileSessionTerminalWebview } from '../terminal/session/use-mobile-session-terminal-webview'
import { useMobileSessionTerminalSendActions } from '../terminal/session/input-controls/use-mobile-session-terminal-send-actions'
import { useMobileSessionFileActions } from '../files/session-documents/use-mobile-session-file-actions'
import { useMobileSessionTerminalInput } from '../terminal/session/input-controls/use-mobile-session-terminal-input'
import { useMobileSessionAccessorySelection } from '../terminal/session/accessory-keys/use-mobile-session-accessory-selection'
import { useTerminalDockKeys } from '../terminal/session/accessory-keys/use-terminal-dock-keys'
import { useMobileSessionAttachments } from '../files/attachments/use-mobile-session-attachments'
import { useMobileSessionTerminalCreateActions } from '../terminal/session/creation/use-mobile-session-terminal-create-actions'
import { useMobileSessionContentCreateActions } from './use-mobile-session-content-create-actions'
import { useMobileSessionCloseActions } from './tabs/use-mobile-session-close-actions'
import { useMobileSessionBulkClose } from './tabs/use-mobile-session-bulk-close'
import { useMobileSessionPresentation } from './use-mobile-session-presentation'
import { useMobileSessionPanelRouteActions } from './use-mobile-session-panel-route-actions'
import { useMobileSessionBot } from './use-mobile-session-bot'

/** What the user can do on the session screen, over its state and tabs. */
export function useMobileSessionActionGroups(
  groups: MobileSessionStateGroups & MobileSessionTabGroups,
  itemAccess: MobileSessionItemLink['access']
): MobileSessionActionGroups {
  const {
    route,
    connection,
    workspace,
    screenLayout,
    tabState,
    terminalState,
    terminalPreferences,
    documents,
    diffNotes,
    creation,
    sheets,
    hostDetails,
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
    terminalList,
    tabApplication,
    documentReaders,
    diffNoteActions,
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
  const terminalCreate = useMobileSessionTerminalCreateActions({
    route,
    connection,
    tabState,
    terminalState,
    creation,
    connectionRefs,
    panes,
    streams,
    selection,
    feedback,
    nativeChat,
    subscriptions,
    terminalSubscriber,
    tabReconciliation
  })
  const contentCreate = useMobileSessionContentCreateActions({
    route,
    connection,
    tabState,
    creation,
    selection,
    hostFeatures,
    feedback,
    tabReconciliation
  })
  const closeActions = useMobileSessionCloseActions({
    route,
    connection,
    tabState,
    terminalState,
    documents,
    sheets,
    streams,
    selection,
    feedback,
    subscriptions,
    terminalSubscriber,
    terminalList,
    tabApplication,
    tabReconciliation,
    tabSwitching
  })
  const bulkClose = useMobileSessionBulkClose({
    route,
    connection,
    tabState,
    documents,
    selection,
    feedback,
    tabApplication,
    tabReconciliation,
    tabSwitching,
    closeActions
  })
  const presentation = useMobileSessionPresentation({
    route,
    connection,
    workspace,
    screenLayout,
    tabState,
    terminalState,
    creation,
    hostDetails,
    selection,
    nativeChat,
    terminalCreate,
    bulkClose
  })
  const panelRoutes = useMobileSessionPanelRouteActions({
    route,
    workspace,
    screenLayout,
    diffNotes,
    creation,
    sheets,
    hostFeatures,
    feedback,
    diffNoteActions,
    attachments,
    terminalCreate
  })
  const bot = useMobileSessionBot(
    {
      route,
      connection,
      screenLayout,
      sheets,
      selection,
      feedback,
      nativeChat,
      tabReconciliation,
      bulkClose,
      panelRoutes
    },
    itemAccess
  )
  return {
    terminalWebview,
    terminalSend,
    terminalInput,
    fileActions,
    accessorySelection,
    attachments,
    terminalCreate,
    contentCreate,
    closeActions,
    bulkClose,
    presentation,
    panelRoutes,
    bot,
    hostSettings,
    dockKeys
  }
}
