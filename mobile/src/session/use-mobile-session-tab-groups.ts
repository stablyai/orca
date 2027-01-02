import type { MobileSessionStateGroups, MobileSessionTabGroups } from './mobile-session-groups'
import { useMobileSessionTerminalSubscription } from '../terminal/session/streaming/use-mobile-session-terminal-subscription'
import { useMobileSessionTerminalStreamDisplay } from '../terminal/session/streaming/use-mobile-session-terminal-stream-display'
import { useMobileSessionTerminalList } from '../terminal/session/inventory/use-mobile-session-terminal-list'
import { useMobileSessionTabApplication } from './tabs/use-mobile-session-tab-application'
import { useMobileSessionDocumentReaders } from '../files/session-documents/use-mobile-session-document-readers'
import { useOpenDocumentRefresh } from '../files/session-documents/use-open-document-refresh'
import { useMobileSessionDiffComments } from '../source-control/review/review-notes/use-mobile-session-diff-comments'
import { useMobileSessionMarkdownActions } from '../files/session-documents/use-mobile-session-markdown-actions'
import { useMobileSessionTabReconciliation } from './tabs/use-mobile-session-tab-reconciliation'
import { useSessionHostDetails } from './use-session-host-details'
import { useMobileSessionLifecycle } from './use-mobile-session-lifecycle'
import { useMobileSessionKeyboardState } from '../terminal/session/input-controls/use-mobile-session-keyboard-state'
import { useMobileSessionStartup } from './use-mobile-session-startup'
import { useMobileSessionPreferenceFocus } from './use-mobile-session-preference-focus'
import { useMobileSessionTabNavigation } from './tabs/use-mobile-session-tab-navigation'
import { useMobileSessionStoredTab } from './use-mobile-session-stored-tab'

/** The session's terminal streams, tab strip and documents, over the screen state. */
export function useMobileSessionTabGroups(
  groups: MobileSessionStateGroups
): MobileSessionTabGroups {
  const {
    route,
    connection,
    tabState,
    terminalState,
    terminalPreferences,
    keyPreferences,
    documents,
    diffNotes,
    creation,
    sheets,
    connectionRefs,
    panes,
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
  } = groups
  const terminalSubscriber = useMobileSessionTerminalSubscription({
    connection,
    tabState,
    terminalState,
    connectionRefs,
    panes,
    streams,
    selection,
    inventoryRecovery,
    feedback,
    nativeChat,
    subscriptions
  })
  const streamDisplay = useMobileSessionTerminalStreamDisplay({
    connection,
    tabState,
    terminalState,
    connectionRefs,
    panes,
    streams,
    selection,
    nativeChat,
    subscriptions,
    terminalSubscriber
  })
  const terminalList = useMobileSessionTerminalList({
    route,
    connection,
    tabState,
    terminalState,
    streams,
    selection,
    nativeChat,
    subscriptions,
    streamDisplay
  })
  const tabApplication = useMobileSessionTabApplication({
    route,
    tabState,
    terminalState,
    documents,
    creation,
    connectionRefs,
    panes,
    streams,
    selection,
    nativeChat,
    subscriptions,
    terminalSubscriber,
    terminalList
  })
  const documentReaders = useMobileSessionDocumentReaders({
    route,
    connection,
    tabState,
    documents
  })
  useOpenDocumentRefresh(
    { route, connection, documents },
    selection.activeSessionTab,
    documentReaders
  )
  const diffNoteActions = useMobileSessionDiffComments({
    route,
    connection,
    tabState,
    diffNotes,
    feedback
  })
  const markdownActions = useMobileSessionMarkdownActions({
    route,
    connection,
    tabState,
    documents,
    selection,
    feedback,
    dictationControls,
    tabApplication,
    documentReaders
  })
  const tabReconciliation = useMobileSessionTabReconciliation({
    route,
    connection,
    tabState,
    terminalState,
    documents,
    creation,
    sheets,
    streams,
    gestureQueues,
    selection,
    inventoryRecovery,
    hostFeatures,
    streamDisplay,
    terminalList,
    tabApplication
  })
  const hostDetails = useSessionHostDetails(route.hostId)
  const lifecycle = useMobileSessionLifecycle({
    connection,
    keyPreferences,
    connectionRefs,
    panes,
    streams,
    selection,
    feedback,
    subscriptions,
    terminalSubscriber
  })
  const keyboardState = useMobileSessionKeyboardState({
    route,
    connection,
    terminalState,
    terminalPreferences,
    keyPreferences,
    connectionRefs,
    panes,
    streams,
    selection,
    nativeChat,
    subscriptions,
    terminalSubscriber
  })
  useMobileSessionStartup({
    route,
    connection,
    tabState,
    terminalState,
    documents,
    panes,
    streams,
    gestureQueues,
    selection,
    liveInput,
    feedback,
    subscriptions,
    terminalList,
    tabReconciliation
  })
  useMobileSessionStoredTab({
    route,
    connection,
    tabState,
    terminalState,
    streams,
    selection,
    nativeChat,
    tabReconciliation
  })
  const preferenceFocus = useMobileSessionPreferenceFocus({ terminalPreferences })
  const { tabSwitching, nativeSessions } = useMobileSessionTabNavigation({
    route,
    connection,
    tabState,
    terminalState,
    documents,
    creation,
    panes,
    streams,
    selection,
    feedback,
    subscriptions,
    terminalSubscriber,
    tabApplication,
    documentReaders,
    tabReconciliation
  })
  return {
    terminalSubscriber,
    streamDisplay,
    terminalList,
    tabApplication,
    documentReaders,
    diffNoteActions,
    markdownActions,
    tabReconciliation,
    hostDetails,
    lifecycle,
    keyboardState,
    preferenceFocus,
    tabSwitching,
    nativeSessions
  }
}
