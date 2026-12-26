import type { StateCreator } from 'zustand'
import type { AppState } from '../../types'
import type { TabsSlice } from './tabs-slice-contract'
import { createTabsCreateActions } from './tabs-create-actions'
import { createTabsFocusActions } from './tabs-focus-actions'
import { createTabsCloseActions } from './tabs-close-actions'
import { createTabsBulkCloseActions } from './tabs-bulk-close-actions'
import { createTabsLabelActions } from './tabs-label-actions'
import { createTabPinActions } from './tab-pin-actions'
import { createTabsGroupActions } from './tabs-group-actions'
import { createTabsMoveActions } from './tabs-move-actions'
import { createTabsDropActions } from './tabs-drop-actions'
import { createTabsSplitRatioActions } from './tabs-split-ratio-actions'
import { createTabsDragPreviewActions } from './tabs-drag-preview-actions'
import { createTabsSessionActions } from './tabs-session-actions'
import { pruneSplitLandingGroupsOnGroupRemoval } from './split-landing-groups'
import {
  createTabGroupMaximizeActions,
  pruneMaximizedGroupsOnLayoutChange
} from './tab-group-maximize'
import { refusingBotSideChats } from './bot-side-chat-pin-rule'
import { runtimeStatusSubscriptionsFor } from '../runtime-status/views/runtime-status-subscriptions'

export const createTabsSlice: StateCreator<AppState, [], [], TabsSlice> = (set, get, api) => {
  pruneSplitLandingGroupsOnGroupRemoval(api)
  pruneMaximizedGroupsOnLayoutChange(api)
  const { invalidateGroupFocus, ...focusActions } = createTabsFocusActions(set, get)
  const pinActions = createTabPinActions(set, get)
  return {
    unifiedTabsByWorktree: {},
    groupsByWorktree: {},
    activeGroupIdByWorktree: {},
    splitLandingGroupIds: {},
    maximizedGroupIdByWorktree: {},
    layoutByWorktree: {},
    ...createTabsCreateActions(set, get),
    ...focusActions,
    ...createTabsCloseActions(set, get),
    ...createTabsBulkCloseActions(set, get),
    ...createTabsLabelActions(set, get),
    ...pinActions,
    pinTab: refusingBotSideChats(
      get,
      () => runtimeStatusSubscriptionsFor(api).readStatuses(),
      pinActions.pinTab
    ),
    ...createTabsGroupActions(set, get, invalidateGroupFocus),
    ...createTabGroupMaximizeActions(set, get),
    ...createTabsMoveActions(set, get),
    ...createTabsDropActions(set, get),
    ...createTabsSplitRatioActions(set),
    ...createTabsDragPreviewActions(set),
    ...createTabsSessionActions(set, get)
  }
}
