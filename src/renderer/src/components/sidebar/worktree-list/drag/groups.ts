import {
  ALL_GROUP_KEY,
  PINNED_GROUP_KEY
} from '../../../../../../shared/sidebar-list/sections/group-keys'
import { getWorktreeHostIdentity } from '../../../../../../shared/worktree/host-qualified-identity'
import type { HostSectionRow } from '../../../../../../shared/sidebar-list/hosts/host-section-rows'
import type { WorktreeDragGroup } from './worktree-manual-order'
import { isFolderLaneSectionKey } from '../../../../../../shared/sidebar-list/folders/folder-workspace-occurrences'

const HOST_DRAG_GROUP_SEPARATOR = '|'

/** Under host sections a row drags only within its own host's copy of a section. */
export function hostScopedDragGroupKey(sectionKey: string, hostHeaderKey: string | null): string {
  return hostHeaderKey ? `${hostHeaderKey}${HOST_DRAG_GROUP_SEPARATOR}${sectionKey}` : sectionKey
}

export function getDragGroupHostHeaderKey(groupKey: string): string | null {
  if (!groupKey.startsWith('host:')) {
    return null
  }
  const separator = groupKey.indexOf(HOST_DRAG_GROUP_SEPARATOR)
  return separator > 0 ? groupKey.slice(0, separator) : null
}

export function getDragGroupSectionKey(groupKey: string): string {
  if (!groupKey.startsWith('host:')) {
    return groupKey
  }
  const separator = groupKey.indexOf(HOST_DRAG_GROUP_SEPARATOR)
  return separator > 0 ? groupKey.slice(separator + 1) : groupKey
}

type MutableWorktreeDragGroup = {
  key: string
  worktreeIds: string[]
  nestedWorktreeIds?: Set<string>
}

function appendDragGroupMember(
  group: MutableWorktreeDragGroup,
  worktreeKey: string,
  depth: number
): void {
  group.worktreeIds.push(worktreeKey)
  if (depth > 0) {
    group.nestedWorktreeIds ??= new Set<string>()
    group.nestedWorktreeIds.add(worktreeKey)
  }
}

/** Group members are host identities: same-id copies on two machines are separate cards to reorder.
 * Rows nested under a folder workspace group by their folder's lane, as getWorktreeDragGroupKeys keys
 * them; every other row groups under the header above it. */
export function getWorktreeDragGroups(rows: HostSectionRow[]): WorktreeDragGroup[] {
  const groups: MutableWorktreeDragGroup[] = []
  let hostHeaderKey: string | null = null
  let currentKey: string | null = null
  let currentGroup: MutableWorktreeDragGroup | null = null
  let folderLaneGroups: Map<string, MutableWorktreeDragGroup> | undefined

  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i]
    if (row.type === 'host-header') {
      hostHeaderKey = row.key
      currentKey = null
      currentGroup = null
      continue
    }
    if (row.type === 'header') {
      currentKey = hostScopedDragGroupKey(row.key, hostHeaderKey)
      currentGroup = null
      continue
    }
    if (
      row.type === 'imported-worktrees-card' ||
      row.type === 'new-external-worktrees-inbox' ||
      row.type === 'pending-creation' ||
      row.type === 'folder-workspace' ||
      row.type === 'project-window-marker'
    ) {
      continue
    }
    const worktreeKey = getWorktreeHostIdentity(row.worktree)
    if (isFolderLaneSectionKey(row.sectionKey)) {
      const laneKey = hostScopedDragGroupKey(row.sectionKey, hostHeaderKey)
      folderLaneGroups ??= new Map<string, MutableWorktreeDragGroup>()
      let laneGroup = folderLaneGroups.get(laneKey)
      if (!laneGroup) {
        laneGroup = { key: laneKey, worktreeIds: [] }
        folderLaneGroups.set(laneKey, laneGroup)
        groups.push(laneGroup)
      }
      appendDragGroupMember(laneGroup, worktreeKey, row.depth)
      continue
    }
    const targetKey =
      currentKey ?? hostScopedDragGroupKey(row.sectionKey || ALL_GROUP_KEY, hostHeaderKey)
    if (!currentGroup || (currentKey === null && groups.at(-1)?.key !== targetKey)) {
      currentGroup = { key: targetKey, worktreeIds: [] }
      groups.push(currentGroup)
    }
    appendDragGroupMember(currentGroup, worktreeKey, row.depth)
  }

  return groups
}

export function hasSidebarDragDropTarget(
  rows: readonly HostSectionRow[],
  groups: readonly WorktreeDragGroup[],
  sourceGroupKey: string
): boolean {
  let draggableWorktreeCount = 0
  for (const group of groups) {
    draggableWorktreeCount += group.worktreeIds.length
    if (draggableWorktreeCount > 1) {
      return true
    }
  }
  let hostHeaderKey: string | null = null
  for (const row of rows) {
    if (row.type === 'host-header') {
      hostHeaderKey = row.key
      continue
    }
    if (row.type === 'folder-workspace') {
      return true
    }
    if (row.type === 'header') {
      if (row.key === PINNED_GROUP_KEY) {
        return true
      }
      if (
        row.icon.kind === 'workspace-status' &&
        hostScopedDragGroupKey(row.key, hostHeaderKey) !== sourceGroupKey
      ) {
        return true
      }
    }
  }
  return false
}

export function getWorktreeDragGroupKeys(rows: readonly HostSectionRow[]): Map<string, string> {
  const groupKeyByRowKey = new Map<string, string>()
  let hostHeaderKey: string | null = null
  for (const row of rows) {
    if (row.type === 'host-header') {
      hostHeaderKey = row.key
      continue
    }
    if (row.type !== 'item') {
      continue
    }
    groupKeyByRowKey.set(
      row.rowKey,
      hostScopedDragGroupKey(row.sectionKey || ALL_GROUP_KEY, hostHeaderKey)
    )
  }
  return groupKeyByRowKey
}
