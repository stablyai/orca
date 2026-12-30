import type { MobileSessionGroups } from '../mobile-session-groups'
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
    | 'creation'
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
  } = groups
  const tabSwitching = useMobileSessionTabSwitching({
    route,
    connection,
    tabState,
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
  // The one owner of opening an existing chat, so a fork's source link follows its selection rules.
  const openNativeSession = useMobileStructuredSessionOpening({
    route,
    connection,
    tabState,
    selection,
    feedback,
    tabSwitching,
    tabApplication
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
  return { tabSwitching, nativeSessions: { openNativeSession } }
}
