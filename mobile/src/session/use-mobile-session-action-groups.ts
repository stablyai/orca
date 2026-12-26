import type {
  MobileSessionActionGroups,
  MobileSessionStateGroups,
  MobileSessionTabGroups
} from './mobile-session-groups'
import type { MobileSessionItemLink } from './mobile-session-item-target'
import { useMobileSessionTerminalActionGroups } from './use-mobile-session-terminal-action-groups'
import { useMobileSessionTerminalCreateActions } from '../terminal/session/creation/use-mobile-session-terminal-create-actions'
import { useMobileSessionContentCreateActions } from './use-mobile-session-content-create-actions'
import { useMobileSessionCloseActions } from './tabs/use-mobile-session-close-actions'
import { useMobileSessionBulkClose } from './tabs/use-mobile-session-bulk-close'
import { useMobileSessionPresentation } from './use-mobile-session-presentation'
import { useMobileSessionPanelRouteActions } from './use-mobile-session-panel-route-actions'
import { useMobileSessionBot } from './use-mobile-session-bot'
import { useMobileTerminalFind } from '../terminal/session/find/use-mobile-terminal-find'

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
    documents,
    diffNotes,
    creation,
    sheets,
    hostDetails,
    connectionRefs,
    panes,
    streams,
    selection,
    hostFeatures,
    feedback,
    nativeChat,
    subscriptions,
    terminalSubscriber,
    terminalList,
    tabApplication,
    diffNoteActions,
    tabReconciliation,
    tabSwitching
  } = groups
  const terminalActions = useMobileSessionTerminalActionGroups(groups)
  const terminalCreate = useMobileSessionTerminalCreateActions({
    route,
    connection,
    workspace,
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
  const terminalFind = useMobileTerminalFind({
    terminalRefs: streams.terminalRefs,
    activeHandle: tabState.activeHandle,
    available:
      !!tabState.activeHandle &&
      !nativeChat.showNativeChat &&
      !bulkClose.activeMarkdownTab &&
      !bulkClose.activeFileTab &&
      !bulkClose.activeBrowserTab &&
      !bulkClose.activePendingTerminalTab &&
      !presentation.showLoadingState &&
      !presentation.showEmptyState &&
      !presentation.showOfflineState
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
    attachments: terminalActions.attachments,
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
    ...terminalActions,
    terminalCreate,
    contentCreate,
    closeActions,
    bulkClose,
    presentation,
    terminalFind,
    panelRoutes,
    bot
  }
}
