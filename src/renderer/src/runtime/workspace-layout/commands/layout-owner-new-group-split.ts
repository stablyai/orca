import type {
  TabGroup,
  TabGroupLayoutNode
} from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import type { NewGroupSplit } from '../../../../../shared/workspace-layout/workspace-layout-command-types'
import type { TabsSlice } from '@/store/slices/tabs/tabs-slice-contract'
import { removeGroupLayoutLeaf } from '../../../../../shared/workspace-layout/tab-groups/tab-group-layout-tree'
import type { WorktreeOperationRouteState } from '@/lib/workspace/ownership/worktree-operation-route'
import { mainHoldsEmptyGroups } from '../server/empty-group-holders'
import { isTabClosePending } from '../intents/layout-owner-pending-tabs'

/** Describe the sole tab’s new group beside its sibling. None for the workspace’s only group. state may predate tab creation, as editor opens do. */
export function newGroupSplitOf(
  state: Pick<TabsSlice, 'groupsByWorktree' | 'layoutByWorktree'> & WorktreeOperationRouteState,
  worktreeId: string,
  groupId: string,
  tabId: string
): { split: NewGroupSplit } | null {
  return newGroupSplitIn(
    state,
    worktreeId,
    state.groupsByWorktree[worktreeId] ?? [],
    state.layoutByWorktree[worktreeId],
    groupId,
    tabId
  )
}

/** As `newGroupSplitOf`, against a candidate group list and layout tree without mutating the store.
 *  Include the split if the group could disappear before the open reaches main. Skip neighbors that
 *  could disappear too. */
export function newGroupSplitIn(
  state: WorktreeOperationRouteState,
  worktreeId: string,
  groups: readonly TabGroup[],
  layout: TabGroupLayoutNode | undefined,
  groupId: string,
  tabId: string
): { split: NewGroupSplit } | null {
  const group = groups.find((entry) => entry.id === groupId)
  if (!group || group.tabOrder.some((id) => id !== tabId && !isTabClosePending(id)) || !layout) {
    return null
  }
  // An older server never got the window's empty groups, so the split names none of them.
  const keepsEmptyGroups = mainHoldsEmptyGroups(state, worktreeId)
  let held: TabGroupLayoutNode | null = layout
  for (const other of groups) {
    const gone =
      other.tabOrder.length > 0 ? other.tabOrder.every(isTabClosePending) : !keepsEmptyGroups
    if (held && other.id !== groupId && gone) {
      held = removeGroupLayoutLeaf(held, other.id)
    }
  }
  return held ? splitBeside(held, groupId) : null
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
