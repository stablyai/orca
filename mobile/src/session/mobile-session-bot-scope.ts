import type { MobileSessionPanelRouteActionsModel } from './use-mobile-session-panel-route-actions'

export type MobileSessionBotScope = Pick<
  MobileSessionPanelRouteActionsModel,
  | 'hostId'
  | 'client'
  | 'connState'
  | 'worktreeId'
  | 'isFolderWorkspaceRoute'
  | 'visibleTabs'
  | 'pendingSelectionRef'
  | 'fetchSessionTabs'
  | 'showToast'
  | 'getSendCompletionGeneration'
  | 'showCreateTabDrawer'
  | 'canDockPanel'
  | 'activePanel'
  | 'setActivePanel'
  | 'handlePanelTap'
  | 'botItemsPageSlot'
  | 'itemOnly'
  | 'itemFromChat'
>
