import type { TabGroupLayoutNode } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import type { NewGroupSplit } from '../../../../../shared/workspace-layout/workspace-layout-command-types'
import type { TabsSlice } from '@/store/slices/tabs/tabs-slice-contract'
import { removeGroupLayoutLeaf } from '../../../../../shared/workspace-layout/tab-groups/tab-group-layout-tree'
import { runtimeEnvironmentIdUnlessTwin } from '@/lib/workspace/ownership/resolve-owner'
import type { WorktreeOperationRouteState } from '@/lib/workspace/ownership/worktree-operation-route'
import { serverLayoutApplyRoute } from '../server/server-layout-apply-routes'

/** Describe the sole tab’s new group beside its sibling. None for the workspace’s only group. state may predate tab creation, as editor opens do. */
export function newGroupSplitOf(
  state: Pick<TabsSlice, 'groupsByWorktree' | 'layoutByWorktree'> & WorktreeOperationRouteState,
  worktreeId: string,
  groupId: string,
  tabId: string
): { split: NewGroupSplit } | null {
  const groups = state.groupsByWorktree[worktreeId] ?? []
  const group = groups.find((entry) => entry.id === groupId)
  const layout = state.layoutByWorktree[worktreeId]
  if (!group || group.tabOrder.some((id) => id !== tabId) || !layout) {
    return null
  }
  if (mainHoldsEmptyGroups(state, worktreeId)) {
    return splitBeside(layout, groupId)
  }
  // An older server never got the window's empty groups, so the split names none of them.
  let held: TabGroupLayoutNode | null = layout
  for (const other of groups) {
    if (held && other.id !== groupId && other.tabOrder.length === 0) {
      held = removeGroupLayoutLeaf(held, other.id)
    }
  }
  return held ? splitBeside(held, groupId) : null
}

/** Local main holds them; a server's only with LAYOUT_EMPTY_GROUPS_CAPABILITY. */
function mainHoldsEmptyGroups(state: WorktreeOperationRouteState, worktreeId: string): boolean {
  const environmentId = runtimeEnvironmentIdUnlessTwin(state, worktreeId)
  return (
    !environmentId || serverLayoutApplyRoute(environmentId, worktreeId)?.holdsEmptyGroups === true
  )
}

function splitBeside(node: TabGroupLayoutNode, groupId: string): { split: NewGroupSplit } | null {
  if (node.type === 'leaf') {
    return null
  }
  const isFirst = node.first.type === 'leaf' && node.first.groupId === groupId
  const isSecond = node.second.type === 'leaf' && node.second.groupId === groupId
  if (!isFirst && !isSecond) {
    return splitBeside(node.first, groupId) ?? splitBeside(node.second, groupId)
  }
  const sibling = isFirst ? node.second : node.first
  const sides =
    node.direction === 'horizontal' ? (['left', 'right'] as const) : (['up', 'down'] as const)
  const besideGroupId = edgeGroupId(sibling, 'first')
  const besideLastGroupId = edgeGroupId(sibling, 'second')
  return {
    split: {
      besideGroupId,
      ...(besideLastGroupId !== besideGroupId ? { besideLastGroupId } : {}),
      direction: sides[isFirst ? 0 : 1]
    }
  }
}

function edgeGroupId(node: TabGroupLayoutNode, edge: 'first' | 'second'): string {
  return node.type === 'leaf' ? node.groupId : edgeGroupId(node[edge], edge)
}
