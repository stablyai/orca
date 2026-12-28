// A frame that predates the window's empty groups (an in-flight create, or a server that holds none)
// still draws its own tree: the window's empty groups are laid over it where they sat.

import {
  heldEmptyGroupsOf,
  placeHeldEmptyGroups
} from '../../../../../shared/workspace-layout/tab-groups/held-empty-groups'
import type {
  TabGroup,
  TabGroupLayoutNode
} from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import type { WorkspaceLayout } from '../../../../../shared/workspace-layout/workspace-layout-model'

const asWorkspace = (
  groups: readonly TabGroup[],
  tree: TabGroupLayoutNode | undefined
): WorkspaceLayout => ({
  worktreeId: '',
  tabs: [],
  groups: groups.map(({ id, tabOrder }) => ({ id, tabOrder })),
  ...(tree ? { groupLayout: tree } : {})
})

/** The frame's tree with the window's empty groups placed again; null when `shown` differs from the
 *  frame's groups by anything else, or one of them no longer fits beside the frame's groups. */
export function frameTreeWithHeldEmptyGroups(
  drawn: { groups: readonly TabGroup[]; tree: TabGroupLayoutNode | undefined },
  frame: { groups: readonly TabGroup[]; tree: TabGroupLayoutNode | undefined },
  shown: readonly TabGroup[]
): { tree: TabGroupLayoutNode | undefined } | null {
  const framed = new Set(frame.groups.map((group) => group.id))
  const added = shown.filter((group) => !framed.has(group.id))
  const shownIds = new Set(shown.map((group) => group.id))
  if (
    added.some((group) => group.tabOrder.length > 0) ||
    frame.groups.some((group) => !shownIds.has(group.id))
  ) {
    return null
  }
  const addedIds = new Set(added.map((group) => group.id))
  const held = heldEmptyGroupsOf(asWorkspace(drawn.groups, drawn.tree)).filter((entry) =>
    addedIds.has(entry.groupId)
  )
  const placed = placeHeldEmptyGroups(asWorkspace(frame.groups, frame.tree), held)
  if (placed.kept.length !== added.length) {
    return null
  }
  const loneGroup = shown.length === 1 ? shown[0] : undefined
  return {
    tree:
      placed.workspace.groupLayout ??
      (loneGroup ? { type: 'leaf', groupId: loneGroup.id } : undefined)
  }
}
