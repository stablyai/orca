import type { AppState } from '../../types'
import { floatingGroupIdOf } from '../../../../../shared/floating-tab-group'
import { ownsGlobalSelection } from '../../workspaces/selection/global-selection-owner'
import { buildActiveSurfacePatch } from './tabs-surface'

/** A hidden panel's tabs stop holding the workspace's selection: the active main group takes it back. */
export function selectionLeavingHiddenFloatingPanel(
  state: AppState,
  worktreeId: string
): Partial<AppState> {
  const floatingGroupId = floatingGroupIdOf(state.groupsByWorktree[worktreeId])
  if (!floatingGroupId || !ownsGlobalSelection(state, worktreeId)) {
    return {}
  }
  const panelEntityIds = new Set(
    (state.unifiedTabsByWorktree[worktreeId] ?? [])
      .filter((tab) => tab.groupId === floatingGroupId)
      .map((tab) => tab.entityId)
  )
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
