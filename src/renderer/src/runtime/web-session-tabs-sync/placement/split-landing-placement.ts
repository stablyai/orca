import type { TabGroup } from '#shared/workspace-layout/tab-groups/tab-types'
import { isSplitLandingGroup } from '../../../store/slices/tabs/split-landing-groups'
import type { WebSessionTabsSyncState } from '../state'
import { pruneTabGroupLayout } from '#shared/workspace-layout/tab-groups/tab-group-moves'

/** The host lists no tabs: a waiting split chooser is window content it never knew, so it alone fills the workspace. */
export function keepSplitLandingPlacement(
  state: WebSessionTabsSyncState,
  worktreeId: string,
  currentGroups: TabGroup[]
) {
  const marks = {
    groupsByWorktree: state.groupsByWorktree,
    splitLandingGroupIds: state.splitLandingGroupIds ?? {}
  }
  const groups = currentGroups.filter((group) => isSplitLandingGroup(marks, worktreeId, group))
  if (groups.length === 0) {
    return null
  }
  const keptIds = new Set(groups.map((group) => group.id))
  const focused = state.activeGroupIdByWorktree[worktreeId]
  return {
    groups,
    activeGroupId: focused && keptIds.has(focused) ? focused : groups[0].id,
    layout: pruneTabGroupLayout(state.layoutByWorktree[worktreeId], keptIds)
  }
}
