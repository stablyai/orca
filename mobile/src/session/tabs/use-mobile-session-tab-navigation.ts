import type { MobileSessionGroups } from '../mobile-session-groups'
import { useHomeChatConfirmation } from '../use-home-chat-confirmation'
import { useMobileStructuredSessionOpening } from '../use-mobile-structured-session-opening'
import { useMarkViewedAgentRead } from './use-mark-viewed-agent-read'
import { useMobileSessionTabSwitching } from './use-mobile-session-tab-switching'
import { useNotificationPaneNavigation } from './use-notification-pane-navigation'

/** Which tab is in front: the strip, an existing chat, or the pane a notification names. */
export function useMobileSessionTabNavigation(
  groups: Pick<
    MobileSessionGroups,
    | 'route'
    | 'connection'
    | 'tabState'
    | 'terminalState'
    | 'documents'
    | 'panes'
    | 'streams'
    | 'selection'
    | 'feedback'
    | 'subscriptions'
    | 'terminalSubscriber'
    | 'tabApplication'
    | 'documentReaders'
    | 'tabReconciliation'
  >
) {
  const {
    route,
    connection,
    tabState,
    terminalState,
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
  } = groups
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
  const replacementRequest = useHomeChatConfirmation({
    client: connection.client,
    connState: connection.connState,
    hostId: route.hostId,
    worktreeId: route.worktreeId,
    sessionTabs: tabState.sessionTabs,
    activeSessionTabId: tabState.activeSessionTabId,
    pendingSelectionRef: selection.pendingSelectionRef
  })
  useNotificationPaneNavigation({
    replacementRequest,
    sessionTabs: tabState.sessionTabs,
    terminalsLoaded: terminalState.terminalsLoaded,
    connState: connection.connState,
    switchSessionTab: tabSwitching.switchSessionTab,
    worktreeId: route.worktreeId,
    openNativeSession,
    awaitingInitialRouteOpenRef: subscriptions.awaitingInitialRouteOpenRef
  })
  useMarkViewedAgentRead(connection.client, connection.connState, selection.activeSessionTab)
  return { tabSwitching, nativeSessions: { openNativeSession } }
}
