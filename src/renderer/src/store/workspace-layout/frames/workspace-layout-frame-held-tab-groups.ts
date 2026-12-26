// Held tabs outside main’s group tree move into its nearest group, preserving main’s tree after side opens or group closes.

import type {
  Tab,
  TabGroup,
  TabGroupLayoutNode
} from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import { ensureWorktreeGroup, updateGroup } from '../../slices/tabs/tab-group-state'
import { collectTabGroupLayoutGroupIds } from '../../../../../shared/workspace-layout/tab-groups/tab-group-moves'

/** One workspace as the window draws it. */
export type DrawnWorkspace = {
  tabs: readonly Tab[]
  groups: readonly TabGroup[]
  tree: TabGroupLayoutNode | undefined
  activeGroupId: string | undefined
}

/** Where held tabs go: their new group, the window's groups after the move, and the tab the user
 *  was on when it moved (shown in its new group). */
export type HeldTabPlacement = {
  tabGroupIdById: ReadonlyMap<string, string>
  groups: TabGroup[]
  shownTabId: string | undefined
  /** Set when the window drew no group: the tree of the one made for the tabs. */
  tree?: TabGroupLayoutNode
}

/** The subtree beside `groupId`'s leaf. */
function siblingOf(root: TabGroupLayoutNode, groupId: string): TabGroupLayoutNode | null {
  if (root.type === 'leaf') {
    return null
  }
  const isLeaf = (node: TabGroupLayoutNode): boolean =>
    node.type === 'leaf' && node.groupId === groupId
  if (isLeaf(root.first)) {
    return root.second
  }
  if (isLeaf(root.second)) {
    return root.first
  }
  return siblingOf(root.first, groupId) ?? siblingOf(root.second, groupId)
}

/** Main's first group under the window's sibling of `groupId`, else the active one, else main's first. */
function nearestMainGroup(
  drawn: DrawnWorkspace,
  groupId: string,
  mainIds: ReadonlySet<string>,
  fallback: string
): string {
  const sibling = drawn.tree ? siblingOf(drawn.tree, groupId) : null
  const active = drawn.activeGroupId
  return (
    [...collectTabGroupLayoutGroupIds(sibling)].find((id) => mainIds.has(id)) ??
    (active && mainIds.has(active) ? active : fallback)
  )
}

/** While main has no group: tabs in no drawn group join the active or first one, or a new one. */
function ungroupedTabsPlacement(
  drawn: DrawnWorkspace,
  inMain: (tab: Tab) => boolean
): HeldTabPlacement | null {
  const grouped = new Set(drawn.groups.flatMap((group) => group.tabOrder))
  const ungrouped = drawn.tabs.filter((tab) => !grouped.has(tab.id) && inMain(tab))
  const first = ungrouped[0]
  if (!first) {
    return null
  }
  const groups = [...drawn.groups]
  const { group, created } = ensureWorktreeGroup(groups, first.worktreeId, drawn.activeGroupId)
  const ids = ungrouped.map((tab) => tab.id)
  return {
    tabGroupIdById: new Map(ids.map((id) => [id, group.id])),
    groups: updateGroup(created ? [group] : groups, {
      ...group,
      tabOrder: [...group.tabOrder, ...ids]
    }),
    shownTabId: undefined,
    ...(created ? { tree: { type: 'leaf', groupId: group.id } } : {})
  }
}

/** Each tab `inMain` names, drawn outside `mainGroups`, at the end of the nearest; null when none. */
export function heldTabsInMainGroups(
  drawn: DrawnWorkspace,
  mainGroups: readonly TabGroup[],
  inMain: (tab: Tab) => boolean
): HeldTabPlacement | null {
  const first = mainGroups[0]
  if (!first) {
    return ungroupedTabsPlacement(drawn, inMain)
  }
  const mainIds = new Set(mainGroups.map((group) => group.id))
  const strays = new Map(
    drawn.tabs
      .filter((tab) => inMain(tab) && !mainIds.has(tab.groupId))
      .map((tab) => [tab.id, nearestMainGroup(drawn, tab.groupId, mainIds, first.id)])
  )
  if (strays.size === 0) {
    return null
  }
  const into = (groupId: string): string[] =>
    [...strays].filter(([, to]) => to === groupId).map(([id]) => id)
  // Move the user’s shown tab and activate its new group; other moved tabs must not replace the current view.
  const activeGroup = drawn.groups.find((group) => group.id === drawn.activeGroupId)
  const shownId =
    activeGroup?.activeTabId && strays.has(activeGroup.activeTabId)
      ? activeGroup.activeTabId
      : undefined
  const withMoved = (group: TabGroup): TabGroup => ({
    ...group,
    tabOrder: [...group.tabOrder.filter((id) => !strays.has(id)), ...into(group.id)]
  })
  return {
    tabGroupIdById: strays,
    groups: [
      ...drawn.groups.map(withMoved),
      // A main group the window does not draw yet: drawn as main has it, plus the tabs moved in.
      ...mainGroups
        .filter((group) => !drawn.groups.some((candidate) => candidate.id === group.id))
        .filter((group) => into(group.id).length > 0)
        .map(withMoved)
    ],
    shownTabId: shownId
  }
}
