import type { useTerminalHostSettings } from '../terminal/preferences/use-terminal-host-settings'
import type { useMobileSessionFoundation } from './use-mobile-session-foundation'
import type { useMobileSessionScreenState } from './use-mobile-session-screen-state'
import type { useSessionConnectionRefs } from './use-session-connection-refs'
import type { useSessionHostDetails } from './use-session-host-details'
import type { useSessionSelection } from './tabs/use-session-selection'
import type { useTerminalPanes } from '../terminal/session/pane-layout/use-terminal-panes'
import type { useTerminalStreamRecords } from '../terminal/session/streaming/use-terminal-stream-records'
import type { TerminalGestureQueues } from '../terminal/session/input-controls/terminal-gesture-queues'
import type { useSessionLiveInput } from '../terminal/session/input-controls/use-session-live-input'
import type { useMobileTerminalInventoryRecoveryBridge } from '../terminal/session/inventory/use-mobile-terminal-inventory-recovery'
import type { useMobileSessionFeedbackCapabilities } from './use-mobile-session-feedback-capabilities'
import type { useMobileSessionNativeChatDictation } from './use-mobile-session-native-chat-dictation'
import type { useMobileSessionTerminalSubscriptionFoundation } from '../terminal/session/streaming/use-mobile-session-terminal-subscription-foundation'
import type { useMobileSessionTerminalSubscription } from '../terminal/session/streaming/use-mobile-session-terminal-subscription'
import type { useMobileSessionTerminalStreamDisplay } from '../terminal/session/streaming/use-mobile-session-terminal-stream-display'
import type { useMobileSessionTerminalList } from '../terminal/session/inventory/use-mobile-session-terminal-list'
import type { useMobileSessionTabApplication } from './tabs/use-mobile-session-tab-application'
import type { useMobileSessionDocumentReaders } from '../files/session-documents/use-mobile-session-document-readers'
import type { useMobileSessionDiffComments } from '../source-control/review/review-notes/use-mobile-session-diff-comments'
import type { useMobileSessionMarkdownActions } from '../files/session-documents/use-mobile-session-markdown-actions'
import type { useMobileSessionTabReconciliation } from './tabs/use-mobile-session-tab-reconciliation'
import type { useMobileSessionLifecycle } from './use-mobile-session-lifecycle'
import type { useMobileSessionKeyboardState } from '../terminal/session/input-controls/use-mobile-session-keyboard-state'
import type { useMobileSessionPreferenceFocus } from './use-mobile-session-preference-focus'
import type { useMobileSessionTabSwitching } from './tabs/use-mobile-session-tab-switching'
import type { useMobileStructuredSessionOpening } from './use-mobile-structured-session-opening'
import type { useMobileSessionTerminalWebview } from '../terminal/session/use-mobile-session-terminal-webview'
import type { useMobileSessionTerminalSendActions } from '../terminal/session/input-controls/use-mobile-session-terminal-send-actions'
import type { useMobileSessionTerminalInput } from '../terminal/session/input-controls/use-mobile-session-terminal-input'
import type { useMobileSessionFileActions } from '../files/session-documents/use-mobile-session-file-actions'
import type { useMobileSessionAccessorySelection } from '../terminal/session/accessory-keys/use-mobile-session-accessory-selection'
import type { useTerminalDockKeys } from '../terminal/session/accessory-keys/use-terminal-dock-keys'
import type { useMobileSessionAttachments } from '../files/attachments/use-mobile-session-attachments'
import type { useMobileSessionTerminalCreateActions } from '../terminal/session/creation/use-mobile-session-terminal-create-actions'
import type { useMobileSessionContentCreateActions } from './use-mobile-session-content-create-actions'
import type { useMobileSessionCloseActions } from './tabs/use-mobile-session-close-actions'
import type { useMobileSessionBulkClose } from './tabs/use-mobile-session-bulk-close'
import type { useMobileSessionPresentation } from './use-mobile-session-presentation'
import type { useMobileSessionPanelRouteActions } from './use-mobile-session-panel-route-actions'
import type { useMobileSessionBot } from './use-mobile-session-bot'

type Foundation = ReturnType<typeof useMobileSessionFoundation>
type ScreenState = ReturnType<typeof useMobileSessionScreenState>
type FeedbackCapabilities = ReturnType<typeof useMobileSessionFeedbackCapabilities>
type NativeChatDictation = ReturnType<typeof useMobileSessionNativeChatDictation>

// Each field has one owner. Hooks and views name the groups they read.
export type MobileSessionStateGroups = {
  route: Foundation['route']
  connection: Foundation['connection']
  workspace: Foundation['workspace']
  screenLayout: Foundation['screenLayout']
  tabState: ScreenState['tabState']
  terminalState: ScreenState['terminalState']
  terminalPreferences: ScreenState['terminalPreferences']
  keyPreferences: ScreenState['keyPreferences']
  documents: ScreenState['documents']
  diffNotes: ScreenState['diffNotes']
  creation: ScreenState['creation']
  sheets: ScreenState['sheets']
  dictationSettings: ScreenState['dictationSettings']
  toastState: ScreenState['toastState']
  liveInputDraft: ScreenState['liveInputDraft']
  connectionRefs: ReturnType<typeof useSessionConnectionRefs>
  panes: ReturnType<typeof useTerminalPanes>
  visiblePanes: NativeChatDictation['visiblePanes']
  streams: ReturnType<typeof useTerminalStreamRecords>
  gestureQueues: TerminalGestureQueues
  selection: ReturnType<typeof useSessionSelection>
  liveInput: ReturnType<typeof useSessionLiveInput>
  inventoryRecovery: ReturnType<typeof useMobileTerminalInventoryRecoveryBridge>
  hostFeatures: FeedbackCapabilities['hostFeatures']
  feedback: FeedbackCapabilities['feedback']
  dictationControls: NativeChatDictation['dictationControls']
  nativeChat: NativeChatDictation['nativeChat']
  subscriptions: ReturnType<typeof useMobileSessionTerminalSubscriptionFoundation>
}

export type MobileSessionTabGroups = {
  terminalSubscriber: ReturnType<typeof useMobileSessionTerminalSubscription>
  streamDisplay: ReturnType<typeof useMobileSessionTerminalStreamDisplay>
  terminalList: ReturnType<typeof useMobileSessionTerminalList>
  tabApplication: ReturnType<typeof useMobileSessionTabApplication>
  documentReaders: ReturnType<typeof useMobileSessionDocumentReaders>
  diffNoteActions: ReturnType<typeof useMobileSessionDiffComments>
  markdownActions: ReturnType<typeof useMobileSessionMarkdownActions>
  tabReconciliation: ReturnType<typeof useMobileSessionTabReconciliation>
  hostDetails: ReturnType<typeof useSessionHostDetails>
  lifecycle: ReturnType<typeof useMobileSessionLifecycle>
  keyboardState: ReturnType<typeof useMobileSessionKeyboardState>
  preferenceFocus: ReturnType<typeof useMobileSessionPreferenceFocus>
  tabSwitching: ReturnType<typeof useMobileSessionTabSwitching>
  nativeSessions: { openNativeSession: ReturnType<typeof useMobileStructuredSessionOpening> }
}

export type MobileSessionTerminalActionGroups = {
  terminalWebview: ReturnType<typeof useMobileSessionTerminalWebview>
  terminalSend: ReturnType<typeof useMobileSessionTerminalSendActions>
  terminalInput: ReturnType<typeof useMobileSessionTerminalInput>
  fileActions: ReturnType<typeof useMobileSessionFileActions>
  accessorySelection: ReturnType<typeof useMobileSessionAccessorySelection>
  attachments: ReturnType<typeof useMobileSessionAttachments>
  hostSettings: ReturnType<typeof useTerminalHostSettings>
  dockKeys: ReturnType<typeof useTerminalDockKeys>
}

export type MobileSessionActionGroups = MobileSessionTerminalActionGroups & {
  terminalCreate: ReturnType<typeof useMobileSessionTerminalCreateActions>
  contentCreate: ReturnType<typeof useMobileSessionContentCreateActions>
  closeActions: ReturnType<typeof useMobileSessionCloseActions>
  bulkClose: ReturnType<typeof useMobileSessionBulkClose>
  presentation: ReturnType<typeof useMobileSessionPresentation>
  panelRoutes: ReturnType<typeof useMobileSessionPanelRouteActions>
  bot: ReturnType<typeof useMobileSessionBot>
}

/** What the session screen renders from. */
export type MobileSessionGroups = MobileSessionStateGroups &
  MobileSessionTabGroups &
  MobileSessionActionGroups
