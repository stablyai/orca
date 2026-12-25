import type { MobileSessionStateGroups, MobileSessionTabGroups } from './mobile-session-groups'
import { useMobileStructuredSessionOpening } from './use-mobile-structured-session-opening'
import { useNotificationPaneNavigation } from './tabs/use-notification-pane-navigation'
import { useMobileSessionTerminalSubscription } from '../terminal/session/streaming/use-mobile-session-terminal-subscription'
import { useMobileSessionTerminalStreamDisplay } from '../terminal/session/streaming/use-mobile-session-terminal-stream-display'
import { useMobileSessionTerminalList } from '../terminal/session/inventory/use-mobile-session-terminal-list'
import { useMobileSessionTabApplication } from './tabs/use-mobile-session-tab-application'
import { useMobileSessionDocumentReaders } from '../files/session-documents/use-mobile-session-document-readers'
import { useMobileSessionDiffComments } from '../source-control/review/review-notes/use-mobile-session-diff-comments'
import { useMobileSessionMarkdownActions } from '../files/session-documents/use-mobile-session-markdown-actions'
import { useMobileSessionTabReconciliation } from './tabs/use-mobile-session-tab-reconciliation'
import { useMarkViewedAgentRead } from './tabs/use-mark-viewed-agent-read'
import { useMobileSessionLifecycle } from './use-mobile-session-lifecycle'
import { useMobileSessionKeyboardState } from '../terminal/session/input-controls/use-mobile-session-keyboard-state'
import { useMobileSessionStartup } from './use-mobile-session-startup'
import { useMobileSessionPreferenceFocus } from './use-mobile-session-preference-focus'
import { useMobileSessionTabSwitching } from './tabs/use-mobile-session-tab-switching'
import { useMobileSessionStoredChatTab } from './use-mobile-session-stored-chat-tab'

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
    hostDetails,
    connectionRefs,
    panes,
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
    markdownSaves,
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
  const lifecycle = useMobileSessionLifecycle({
    route,
    connection,
    keyPreferences,
    hostDetails,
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
    deferredActions,
    feedback,
    subscriptions,
    terminalList,
    tabReconciliation
  })
  useMobileSessionStoredChatTab({ route, tabState, selection, nativeChat })
  const preferenceFocus = useMobileSessionPreferenceFocus({ terminalPreferences })
  const tabSwitching = useMobileSessionTabSwitching({
    route,
    connection,
    tabState,
    documents,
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
  // The one owner of opening an existing chat, so a fork's source link follows its selection rules.
  const openNativeSession = useMobileStructuredSessionOpening({
    route,
    connection,
    tabState,
    selection,
    feedback,
    tabSwitching
  })
  useNotificationPaneNavigation({
    sessionTabs: tabState.sessionTabs,
    terminalsLoaded: terminalState.terminalsLoaded,
    connState: connection.connState,
    switchSessionTab: tabSwitching.switchSessionTab,
    worktreeId: route.worktreeId,
    openNativeSession,
    awaitingInitialRouteOpenRef: subscriptions.awaitingInitialRouteOpenRef
  })
  useMarkViewedAgentRead(connection.client, connection.connState, selection.activeSessionTab)
  const nativeSessions = { openNativeSession }
  return {
    terminalSubscriber,
    streamDisplay,
    terminalList,
    tabApplication,
    documentReaders,
    diffNoteActions,
    markdownActions,
    tabReconciliation,
    lifecycle,
    keyboardState,
    preferenceFocus,
    tabSwitching,
    nativeSessions
  }
}
