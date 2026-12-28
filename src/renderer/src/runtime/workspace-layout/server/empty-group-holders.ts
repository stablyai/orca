// Which main holds a workspace's empty split groups: local main does, and a paired server only with
// LAYOUT_EMPTY_GROUPS_CAPABILITY. Against an older server they stay the window's own, as today.

import { runtimeEnvironmentIdUnlessTwin } from '@/lib/workspace/ownership/resolve-owner'
import type { WorktreeOperationRouteState } from '@/lib/workspace/ownership/worktree-operation-route'
import type { TabGroup } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import { workspaceRootGroupId } from '#shared/workspace-layout/persistence/workspace-layout-minted-ids'
import type { HeldDrawnTabs } from '@/store/workspace-layout/frames/workspace-layout-frame-held-tabs'
import { serverLayoutApplyRoute } from './server-layout-apply-routes'

export function mainHoldsEmptyGroups(
  state: WorktreeOperationRouteState,
  worktreeId: string
): boolean {
  const environmentId = runtimeEnvironmentIdUnlessTwin(state, worktreeId)
  return (
    !environmentId || serverLayoutApplyRoute(environmentId, worktreeId)?.holdsEmptyGroups === true
  )
}

/** The window's own empty groups where its main does not hold them: frames keep them as drawn.
 *  No main holds an empty workspace's root, so it stays while the frame draws no group there. */
export function heldWithLocalEmptyGroups(
  state: WorktreeOperationRouteState & { groupsByWorktree: Record<string, TabGroup[]> },
  keys: readonly string[],
  held: HeldDrawnTabs,
  drawsNoGroup: (key: string) => boolean
): HeldDrawnTabs {
  const local = new Map<string, ReadonlySet<string>>()
  for (const key of keys) {
    const groups = state.groupsByWorktree[key] ?? []
    const empty = groups.filter((group) => !group.tabOrder.length)
    const isLoneRoot =
      groups.length === 1 && empty[0]?.id === workspaceRootGroupId(key) && drawsNoGroup(key)
    if (isLoneRoot || (empty.length > 0 && !mainHoldsEmptyGroups(state, key))) {
      local.set(key, new Set(empty.map((group) => group.id)))
    }
  }
  if (local.size === 0) {
    return held
  }
  return {
    ...held,
    // Only the groups: the frame's tree still draws, with them laid over it.
    isTabHeld: (workspace, id) =>
      held.isTabHeld(workspace, id) || local.get(workspace)?.has(id) === true
  }
}
