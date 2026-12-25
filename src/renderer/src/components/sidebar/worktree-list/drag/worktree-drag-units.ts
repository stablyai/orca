import type { WorktreeDragGroup } from './worktree-manual-order'
import { isFolderLaneSectionKey } from '../../../../../../shared/sidebar-list/folders/folder-workspace-occurrences'
import {
  ALL_GROUP_KEY,
  PINNED_GROUP_KEY
} from '../../../../../../shared/sidebar-list/sections/group-keys'
import { getNaturalWorktreeKeys } from '../listing/natural-worktree-keys'
import { getFolderWorkspaceDragGroupKey, hostScopedDragGroupKey } from './groups'
import { composeWorktreeHostIdentity } from '../../../../../../shared/worktree/host-qualified-identity'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import { getFolderWorkspaceHostIdentity } from '../../../../../../shared/folder-workspaces/folder-workspace-worktree'
import type { FolderWorkspace } from '../../../../../../shared/folder-workspaces/folder-workspace-types'

export type WorktreeDragUnitGroup = WorktreeDragGroup & {
  units: { worktreeId: string; worktreeIds: string[] }[]
}

type WorktreeDragUnitRow =
  | { type: 'host-header'; key: string }
  | { type: 'header'; key: string }
  | {
      type: 'item'
      worktree: { id: string; hostId?: ExecutionHostId }
      depth: number
      sectionKey: string
    }
  | { type: 'imported-worktrees-card' }
  | { type: 'new-external-worktrees-inbox' }
  | { type: 'pending-creation' }
  | {
      type: 'folder-workspace'
      folderWorkspace: Pick<
        FolderWorkspace,
        'id' | 'projectGroupId' | 'executionHostId' | 'connectionId'
      >
    }
  | { type: 'project-window-marker' }

/** The dragged card's workspace parent rows, whose children it can reorder among. */
function getSplitParentIndexes(
  rows: readonly WorktreeDragUnitRow[],
  draggingWorktreeId: string | null | undefined
): Set<number> {
  const parents = new Set<number>()
  if (!draggingWorktreeId) {
    return parents
  }
  rows.forEach((row, index) => {
    if (
      row.type !== 'item' ||
      row.depth <= 0 ||
      composeWorktreeHostIdentity(row.worktree.hostId, row.worktree.id) !== draggingWorktreeId
    ) {
      return
    }
    for (let parent = index - 1; parent >= 0; parent--) {
      const candidate = rows[parent]!
      // A folder workspace parent is not an item row; its children already have their own units.
      if (candidate.type !== 'item') {
        return
      }
      if (candidate.depth < row.depth) {
        parents.add(parent)
        return
      }
    }
  })
  return parents
}

/**
 * Unit members are host identities, matching getWorktreeDragGroups. A workspace parent's subtree
 * is one unit, except while one of its children is dragged: then its children are units too.
 */
export function getWorktreeDragUnitGroups(
  rows: readonly WorktreeDragUnitRow[],
  draggingWorktreeId?: string | null
): WorktreeDragUnitGroup[] {
  const splitParents = getSplitParentIndexes(rows, draggingWorktreeId)
  const groups: WorktreeDragUnitGroup[] = []
  let hostHeaderKey: string | null = null
  let current: { key: string; units: WorktreeDragUnitGroup['units']; fromHeader: boolean } | null =
    null
  const lanes = new Map<string, { key: string; units: WorktreeDragUnitGroup['units'] }>()
  const laneFor = (key: string): { key: string; units: WorktreeDragUnitGroup['units'] } => {
    let lane = lanes.get(key)
    if (!lane) {
      lane = { key, units: [] }
      lanes.set(key, lane)
      groups.push({ key, units: lane.units, worktreeIds: [] })
    }
    return lane
  }
  // A folder workspace row is a unit of its own group, so the rows nested under it start their own
  // units; within them, a unit is a row plus the deeper rows below it.
  let folderChildUnit: { units: WorktreeDragUnitGroup['units']; depth: number } | null = null
  // The dragged card's parent: while inside its subtree, the parent's children start units.
  let split: { units: WorktreeDragUnitGroup['units']; depth: number } | null = null
  let naturalWorktreeKeys: Set<string> | undefined

  for (let index = 0; index < rows.length; index++) {
    const row = rows[index]!
    if (row.type === 'host-header') {
      hostHeaderKey = row.key
      folderChildUnit = null
      split = null
      current = null
      continue
    }
    if (row.type === 'header') {
      folderChildUnit = null
      split = null
      current = {
        key: hostScopedDragGroupKey(row.key, hostHeaderKey),
        units: [],
        fromHeader: true
      }
      groups.push({
        key: current.key,
        units: current.units,
        worktreeIds: current.units.map((unit) => unit.worktreeId)
      })
      continue
    }
    if (
      row.type === 'imported-worktrees-card' ||
      row.type === 'new-external-worktrees-inbox' ||
      row.type === 'pending-creation' ||
      row.type === 'folder-workspace' ||
      row.type === 'project-window-marker'
    ) {
      if (row.type === 'folder-workspace') {
        folderChildUnit = { units: [], depth: Number.POSITIVE_INFINITY }
        split = null
        const groupKey = getFolderWorkspaceDragGroupKey(
          current?.key ?? null,
          row.folderWorkspace.projectGroupId
        )
        if (groupKey) {
          const worktreeId = getFolderWorkspaceHostIdentity(row.folderWorkspace)
          laneFor(groupKey).units.push({ worktreeId, worktreeIds: [worktreeId] })
        }
      }
      continue
    }
    const worktreeKey = composeWorktreeHostIdentity(row.worktree.hostId, row.worktree.id)
    if (row.sectionKey === PINNED_GROUP_KEY) {
      naturalWorktreeKeys ??= getNaturalWorktreeKeys(rows)
      if (naturalWorktreeKeys.has(worktreeKey)) {
        continue
      }
    }
    let target: { key: string; units: WorktreeDragUnitGroup['units'] } | null = current
    if (isFolderLaneSectionKey(row.sectionKey)) {
      target = laneFor(hostScopedDragGroupKey(row.sectionKey, hostHeaderKey))
    } else {
      const fallbackKey = hostScopedDragGroupKey(row.sectionKey || ALL_GROUP_KEY, hostHeaderKey)
      if (!current || (!current.fromHeader && current.key !== fallbackKey)) {
        current = {
          key: fallbackKey,
          units: [],
          fromHeader: false
        }
        groups.push({
          key: current.key,
          units: current.units,
          worktreeIds: current.units.map((unit) => unit.worktreeId)
        })
        target = current
      }
    }
    if (!target) {
      continue
    }
    const last = target.units.at(-1)
    let joinsLast: boolean
    if (folderChildUnit && row.depth > 0) {
      joinsLast = folderChildUnit.units === target.units && row.depth > folderChildUnit.depth
      if (!joinsLast) {
        folderChildUnit = { units: target.units, depth: row.depth }
      }
    } else {
      folderChildUnit = null
      joinsLast = row.depth > 0
    }
    if (split) {
      // Past the parent's subtree, the rest of its own parent's subtree is one unit, not one per row.
      const ended = split.units !== target.units || row.depth <= split.depth
      if (ended || row.depth === split.depth + 1) {
        joinsLast = false
      }
      if (ended) {
        split = null
      }
    }
    if (joinsLast && last) {
      last.worktreeIds.push(worktreeKey)
    } else {
      target.units.push({ worktreeId: worktreeKey, worktreeIds: [worktreeKey] })
    }
    if (splitParents.has(index)) {
      split = { units: target.units, depth: row.depth }
    }
  }

  return groups
    .map((group) => ({
      ...group,
      worktreeIds: group.units.map((unit) => unit.worktreeId)
    }))
    .filter((group) => group.worktreeIds.length > 0)
}

export function getFullDropIndexForWorktreeDragUnit(args: {
  groups: readonly WorktreeDragUnitGroup[]
  sourceGroupKey: string
  dropIndex: number
}): number {
  const group = args.groups.find((candidate) => candidate.key === args.sourceGroupKey)
  if (!group) {
    return args.dropIndex
  }
  const boundedDropIndex = Math.max(0, Math.min(group.units.length, args.dropIndex))
  let fullDropIndex = 0
  for (let index = 0; index < boundedDropIndex; index++) {
    fullDropIndex += group.units[index]?.worktreeIds.length ?? 0
  }
  return fullDropIndex
}
