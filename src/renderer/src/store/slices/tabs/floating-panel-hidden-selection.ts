import type { AppState } from '../../types'
import { floatingGroupIdOf } from '../../../../../shared/floating-tab-group'
import { ownsGlobalSelection } from '../../workspaces/selection/global-selection-owner'
import { buildActiveSurfacePatch } from './tabs-surface'

/** Entity ids of the tabs in the workspace's floating panel. */
export function floatingPanelEntityIds(
  state: Pick<AppState, 'groupsByWorktree' | 'unifiedTabsByWorktree'>,
  worktreeId: string
): Set<string> {
  const floatingGroupId = floatingGroupIdOf(state.groupsByWorktree[worktreeId])
  return new Set(
    (state.unifiedTabsByWorktree[worktreeId] ?? [])
      .filter((tab) => floatingGroupId !== null && tab.groupId === floatingGroupId)
      .map((tab) => tab.entityId)
  )
}

/** The tabs a hidden panel keeps out of the workspace's selection; none while it is shown. */
export function hiddenFloatingPanelEntityIds(
  state: Pick<
    AppState,
    'groupsByWorktree' | 'unifiedTabsByWorktree' | 'worktreeFloatingPanelOpenByWorktree'
  >,
  worktreeId: string
): Set<string> | undefined {
  return state.worktreeFloatingPanelOpenByWorktree[worktreeId] === true
    ? undefined
    : floatingPanelEntityIds(state, worktreeId)
}

/** A hidden panel's tabs stop holding the workspace's selection: the active main group takes it back. */
export function selectionLeavingHiddenFloatingPanel(
  state: AppState,
  worktreeId: string
): Partial<AppState> {
  const floatingGroupId = floatingGroupIdOf(state.groupsByWorktree[worktreeId])
  if (!floatingGroupId || !ownsGlobalSelection(state, worktreeId)) {
    return {}
  }
  const panelEntityIds = floatingPanelEntityIds(state, worktreeId)
  const remembered = [
    state.activeTabIdByWorktree[worktreeId],
    state.activeFileIdByWorktree[worktreeId],
    state.activeBrowserTabIdByWorktree[worktreeId]
  ]
  if (!remembered.some((id) => id != null && panelEntityIds.has(id))) {
    return {}
  }
  return buildActiveSurfacePatch(state, worktreeId, state.activeGroupIdByWorktree[worktreeId], {
    ignoredEntityIds: panelEntityIds
  })
}
