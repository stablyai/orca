import type { StateCreator } from 'zustand'
import type { AppState } from '../../types'
import type { TabsSlice } from './tabs-slice-contract'
import { createTabsCreateActions } from './tabs-create-actions'
import { createTabsFocusActions } from './tabs-focus-actions'
import { createTabsCloseActions } from './tabs-close-actions'
import { createTabsBulkCloseActions } from './tabs-bulk-close-actions'
import { createTabsLabelActions } from './tabs-label-actions'
import { createTabsGroupActions } from './tabs-group-actions'
import { createTabsMoveActions } from './tabs-move-actions'
import { createTabsDropActions } from './tabs-drop-actions'
import { createTabsSplitRatioActions } from './tabs-split-ratio-actions'
import { createTabsDragPreviewActions } from './tabs-drag-preview-actions'
import { createTabsSessionActions } from './tabs-session-actions'
import { createTabsClusterActions } from './tabs-cluster-actions'
import { pruneSplitLandingGroupsOnGroupRemoval } from './split-landing-groups'
import { refusingBotSideChats } from './bot-side-chat-pin-rule'
import { runtimeStatusSubscriptionsFor } from '../runtime-status/views/runtime-status-subscriptions'

export const createTabsSlice: StateCreator<AppState, [], [], TabsSlice> = (set, get, api) => {
  pruneSplitLandingGroupsOnGroupRemoval(api)
  const labelActions = createTabsLabelActions(set, get)
  return {
    unifiedTabsByWorktree: {},
    groupsByWorktree: {},
    activeGroupIdByWorktree: {},
    splitLandingGroupIds: {},
    layoutByWorktree: {},
    ...createTabsCreateActions(set, get),
    ...createTabsFocusActions(set, get),
    ...createTabsCloseActions(set, get),
    ...createTabsBulkCloseActions(set, get),
    ...labelActions,
    ...createTabsClusterActions(set, get),
    pinTab: refusingBotSideChats(
      get,
      () => runtimeStatusSubscriptionsFor(api).readStatuses(),
      labelActions.pinTab
    ),
    ...createTabsGroupActions(set, get),
    ...createTabsMoveActions(set, get),
    ...createTabsDropActions(set, get),
    ...createTabsSplitRatioActions(set),
    ...createTabsDragPreviewActions(set),
    ...createTabsSessionActions(set, get)
  }
}
