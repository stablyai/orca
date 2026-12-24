import { retireRemovedNativeChatTabs } from '@/components/native-chat/session/native-chat-removed-tab-retirement'
// Select moved and newly created tabs with the frame showing them (L120); a later reply may already be superseded.

import { createDraftOverlay } from '@/store/status-transaction/draft-overlay'
import type { AppState } from '../../types'
import {
  withFocusedChatTabsSelected,
  withPendingChatFocusSelections,
  type FocusedChatTabSelection
} from './frame-chat-focus-selection'
import {
  withFrameDrawnFollowedTabsSelected,
  withPendingFrameDrawnFollowSelections,
  type FrameDrawnFollowedTabSelection
} from './frame-drawn-follow-selection'
import { ownsGlobalSelection } from '../../workspaces/selection/global-selection-owner'
import {
  dropCreatedTabSelection,
  dropMovedTabSelection,
  pendingCreatedTabSelections,
  pendingMovedTabSelections,
  type CreatedTabSelection,
  type MovedTabSelection
} from '@/runtime/workspace-layout/intents/layout-owner-pane-intents'
import { tabActivationPatch } from './tabs-focus-actions'
import { endsPreviewHere } from './preview-tab-promotion'
import {
  buildActiveSurfacePatch,
  buildWorktreeActiveSurfacePatch,
  deriveActiveSurfaceForWorktree
} from './tabs-surface'
import { focusedTabSelectionKey } from './focused-tab-selection-key'

export { focusedTabSelectionKey }

type SelectionState = Pick<AppState, 'activeGroupIdByWorktree' | 'groupsByWorktree'>

/** The workspace's selection: its active group and each group's active tab. */
export function tabSelectionKey(state: SelectionState, worktreeId: string): string {
  const groups = (state.groupsByWorktree[worktreeId] ?? []).map(
    (group) => `${group.id}:${group.activeTabId ?? ''}`
  )
  return `${state.activeGroupIdByWorktree[worktreeId] ?? ''}|${groups.join(',')}`
}

/** `state` with the moved tab selected, as the window's own move selects it; unchanged when
 *  `state` does not show the tab out of its old group. */
function movedTabSelectionPatch(state: AppState, intent: MovedTabSelection): Partial<AppState> {
  const { worktreeId } = intent
  const tab = state.unifiedTabsByWorktree[worktreeId]?.find((entry) => entry.id === intent.tabId)
  if (!tab || tab.groupId === intent.fromGroupId) {
    return {}
  }
  // The preview kept, no focus time recorded.
  const selected = tabActivationPatch(
    state,
    tab,
    worktreeId,
    { preservePreview: true, recordFocus: false },
    endsPreviewHere(state, worktreeId)
  )
  return {
    ...selected,
    // As focusing a group does: only the active workspace's surface follows.
    ...(state.activeWorktreeId === worktreeId
      ? buildActiveSurfacePatch(createDraftOverlay(state, selected), worktreeId, tab.groupId)
      : {})
  }
}

/** `patch` plus the selection of each moved tab it shows out of its old group, and those moves. */
export function withMovedTabSelections(
  before: AppState,
  patch: Partial<AppState>
): { patch: Partial<AppState>; taken: MovedTabSelection[] } {
  let next: Partial<AppState> = patch
  const taken: MovedTabSelection[] = []
  for (const intent of pendingMovedTabSelections()) {
    if (intent.selection === null) {
      continue
    }
    if (tabSelectionKey(before, intent.worktreeId) !== intent.selection) {
      // The user selected or dragged again since the move.
      dropMovedTabSelection(intent)
      continue
    }
    const selected = movedTabSelectionPatch(createDraftOverlay(before, next), intent)
    if (Object.keys(selected).length > 0) {
      dropMovedTabSelection(intent)
      taken.push(intent)
      next = { ...next, ...selected }
    }
  }
  return { patch: next, taken }
}

/** `state` with each of `taken`'s moved tabs selected, as the frame that took them selects it. */
export function withMovedTabsSelected(
  state: AppState,
  taken: readonly MovedTabSelection[]
): AppState {
  return taken.reduce<AppState>(
    (next, intent) => ({ ...next, ...movedTabSelectionPatch(next, intent) }),
    state
  )
}

/** `state` with the newly created terminal tab selected; unchanged when `state` does not show it yet. */
function createdTabSelectionPatch(state: AppState, intent: CreatedTabSelection): Partial<AppState> {
  const { worktreeId } = intent
  const tab = state.unifiedTabsByWorktree[worktreeId]?.find(
    (entry) => entry.entityId === intent.tabId && entry.contentType === 'terminal'
  )
  if (!tab) {
    return {}
  }
  const selected = tabActivationPatch(
    state,
    tab,
    worktreeId,
    { preservePreview: false, recordFocus: false },
    endsPreviewHere(state, worktreeId)
  )
  const withGroup = createDraftOverlay(state, selected)
  return {
    ...selected,
    ...(ownsGlobalSelection(state, worktreeId)
      ? buildActiveSurfacePatch(withGroup, worktreeId, tab.groupId)
      : buildWorktreeActiveSurfacePatch(withGroup, worktreeId, tab.groupId))
  }
}

/** `patch` plus the selection of each created terminal tab it first draws, and those creates. */
export function withCreatedTabSelections(
  before: AppState,
  patch: Partial<AppState>
): { patch: Partial<AppState>; taken: CreatedTabSelection[] } {
  let next: Partial<AppState> = patch
  const taken: CreatedTabSelection[] = []
  for (const intent of pendingCreatedTabSelections()) {
    if (focusedTabSelectionKey(before, intent.worktreeId) !== intent.selection) {
      // The user switched tabs, groups, or workspaces before main's create frame arrived.
      dropCreatedTabSelection(intent)
      continue
    }
    const selected = createdTabSelectionPatch(createDraftOverlay(before, next), intent)
    if (Object.keys(selected).length > 0) {
      dropCreatedTabSelection(intent)
      taken.push(intent)
      next = { ...next, ...selected }
    }
  }
  return { patch: next, taken }
}

/** `state` with each of `taken`'s newly created tabs selected, as the frame that took them selects it. */
export function withCreatedTabsSelected(
  state: AppState,
  taken: readonly CreatedTabSelection[]
): AppState {
  return taken.reduce<AppState>(
    (next, intent) => ({ ...next, ...createdTabSelectionPatch(next, intent) }),
    state
  )
}

/** Applies every moved, created, and host-focused tab selection taken during a frame flush. */
export function withFramePatchSelections(
  state: AppState,
  taken: readonly FramePatchSelectionsTaken[]
): AppState {
  return taken.reduce<AppState>(
    (next, batch) =>
      withFrameDrawnFollowedTabsSelected(
        withFocusedChatTabsSelected(
          withCreatedTabsSelected(withMovedTabsSelected(next, batch.moved), batch.created),
          batch.focused
        ),
        batch.followed
      ),
    state
  )
}

export type FramePatchSelectionsTaken = {
  moved: MovedTabSelection[]
  created: CreatedTabSelection[]
  focused: FocusedChatTabSelection[]
  followed: FrameDrawnFollowedTabSelection[]
}

function activeGroupTab(
  state: SelectionState,
  worktreeId: string
): { groupId: string | null; tabId: string | null } {
  const groupId = state.activeGroupIdByWorktree[worktreeId] ?? null
  const group = groupId
    ? (state.groupsByWorktree[worktreeId] ?? []).find((entry) => entry.id === groupId)
    : undefined
  return { groupId, tabId: group?.activeTabId ?? null }
}

/** Keep global active* fields aligned when a frame changes the active workspace's focused group or tab. */
function withSyncedGlobalSurface(before: AppState, patch: Partial<AppState>): Partial<AppState> {
  if (!patch.activeGroupIdByWorktree && !patch.groupsByWorktree) {
    return patch
  }
  const after: AppState = createDraftOverlay(before, patch)
  const worktreeId = after.activeWorktreeId
  if (!worktreeId) {
    return patch
  }
  const prev = activeGroupTab(before, worktreeId)
  const next = activeGroupTab(after, worktreeId)
  if (prev.groupId === next.groupId && prev.tabId === next.tabId) {
    return patch
  }
  const derived = deriveActiveSurfaceForWorktree(after, worktreeId, next.groupId)
  if (
    after.activeBrowserTabId === derived.activeBrowserTabId &&
    after.activeFileId === derived.activeFileId &&
    after.activeTabId === derived.activeTabId &&
    after.activeTabType === derived.activeTabType
  ) {
    return patch
  }
  return {
    ...patch,
    activeBrowserTabId: derived.activeBrowserTabId,
    activeFileId: derived.activeFileId,
    activeTabId: derived.activeTabId,
    activeTabType: derived.activeTabType
  }
}

/** Writes a frame's patch, with the selection of each moved or newly created tab it shows. */
export function showFramePatch(
  store: { getState: () => AppState; setState: (patch: Partial<AppState>) => void },
  patch: Partial<AppState>,
  rebuiltWorkspaces: readonly string[] = [],
  selectionBefore?: AppState
): FramePatchSelectionsTaken {
  if (Object.keys(patch).length === 0) {
    return { moved: [], created: [], focused: [], followed: [] }
  }
  const storeBefore = store.getState()
  const before = selectionBefore ?? storeBefore
  const moved = withMovedTabSelections(before, patch)
  const created = withCreatedTabSelections(before, moved.patch)
  const focused = withPendingChatFocusSelections(before, created.patch, rebuiltWorkspaces)
  const followed = withPendingFrameDrawnFollowSelections(before, focused.patch, rebuiltWorkspaces)
  const finalPatch = withSyncedGlobalSurface(storeBefore, followed.patch)
  const nextTabsByWorktree = finalPatch.unifiedTabsByWorktree ?? storeBefore.unifiedTabsByWorktree
  for (const key of rebuiltWorkspaces) {
    retireRemovedNativeChatTabs(
      storeBefore.unifiedTabsByWorktree,
      nextTabsByWorktree,
      key,
      storeBefore
    )
  }
  store.setState(finalPatch)
  return {
    moved: moved.taken,
    created: created.taken,
    focused: focused.taken,
    followed: followed.taken
  }
}
