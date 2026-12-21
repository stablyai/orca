import {
  ALL_GROUP_KEY,
  PINNED_GROUP_KEY
} from '../../../../../../shared/sidebar-list/sections/group-keys'
import { getWorktreeHostIdentity } from '../../../../../../shared/worktree/host-qualified-identity'
import type { HostSectionRow } from '../../../../../../shared/sidebar-list/hosts/host-section-rows'
import type { WorktreeDragGroup } from './worktree-manual-order'
import { isFolderLaneSectionKey } from '../../../../../../shared/sidebar-list/folders/folder-workspace-occurrences'
import { getFolderWorkspaceHostIdentity } from '../../../../../../shared/folder-workspaces/folder-workspace-worktree'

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

/** Folder rows are omitted from drag groups, so nesting is decided from the rendered section. */
export function folderRenderedInSourceSection(
  rows: readonly HostSectionRow[],
  sourceGroupKey: string,
  folderIdentity: string
): boolean {
  const sectionKey = getDragGroupSectionKey(sourceGroupKey)
  const hostKey = getDragGroupHostHeaderKey(sourceGroupKey)
  let host: string | null = null
  let inSection = false
  for (const row of rows) {
    if (row.type === 'host-header') {
      host = row.key
      inSection = false
      continue
    }
    if (hostKey !== null && host !== hostKey) {
      continue
    }
    if (row.type === 'header') {
      inSection = row.key === sectionKey
      continue
    }
    if (
      inSection &&
      row.type === 'folder-workspace' &&
      getFolderWorkspaceHostIdentity(row.folderWorkspace) === folderIdentity
    ) {
      return true
    }
  }
  return false
}

export function getDragGroupSectionKey(groupKey: string): string {
  if (!groupKey.startsWith('host:')) {
    return groupKey
  }
  const separator = groupKey.indexOf(HOST_DRAG_GROUP_SEPARATOR)
  return separator > 0 ? groupKey.slice(separator + 1) : groupKey
}

/** Group members are host identities: same-id copies on two machines are separate cards to reorder.
 * Rows nested under a folder workspace group by their folder's lane, as getWorktreeDragIndexes keys
 * them; every other row groups under the header above it. */
export function getWorktreeDragGroups(rows: HostSectionRow[]): WorktreeDragGroup[] {
  const groups: WorktreeDragGroup[] = []
  let hostHeaderKey: string | null = null
  let currentKey: string | null = null
  let currentIds: string[] | null = null
  let folderLaneIds: Map<string, string[]> | undefined

  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i]
    if (row.type === 'host-header') {
      hostHeaderKey = row.key
      currentKey = null
      currentIds = null
      continue
    }
    if (row.type === 'header') {
      currentKey = hostScopedDragGroupKey(row.key, hostHeaderKey)
      currentIds = null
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
      folderLaneIds ??= new Map<string, string[]>()
      let ids = folderLaneIds.get(laneKey)
      if (!ids) {
        ids = []
        folderLaneIds.set(laneKey, ids)
        groups.push({ key: laneKey, worktreeIds: ids })
      }
      ids.push(worktreeKey)
      continue
    }
    const targetKey =
      currentKey ?? hostScopedDragGroupKey(row.sectionKey || ALL_GROUP_KEY, hostHeaderKey)
    if (!currentIds || (currentKey === null && groups.at(-1)?.key !== targetKey)) {
      currentIds = []
      groups.push({ key: targetKey, worktreeIds: currentIds })
    }
    currentIds.push(worktreeKey)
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

export function getWorktreeDragIndexes(rows: readonly HostSectionRow[]): {
  groupKeyByRowKey: Map<string, string>
  groupIndexByRowKey: Map<string, number>
} {
  const groupKeyByRowKey = new Map<string, string>()
  const groupIndexByRowKey = new Map<string, number>()
  let groupIndexes: Map<string, number> | undefined
  let hostHeaderKey: string | null = null
  let lastSectionKey: string | undefined
  let lastSectionCount = 0
  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i]
    if (row.type === 'host-header') {
      hostHeaderKey = row.key
      continue
    }
    if (row.type === 'header') {
      const headerKey = hostScopedDragGroupKey(row.key, hostHeaderKey)
      if (lastSectionKey !== undefined && lastSectionKey !== headerKey) {
        ;(groupIndexes ??= new Map()).set(lastSectionKey, lastSectionCount)
      }
      lastSectionKey = headerKey
      lastSectionCount = 0
      groupIndexes?.set(headerKey, 0)
      continue
    }
    if (row.type !== 'item') {
      continue
    }
    const sectionKey = hostScopedDragGroupKey(row.sectionKey || ALL_GROUP_KEY, hostHeaderKey)
    if (sectionKey !== lastSectionKey) {
      if (lastSectionKey !== undefined) {
        ;(groupIndexes ??= new Map()).set(lastSectionKey, lastSectionCount)
      }
      lastSectionKey = sectionKey
      lastSectionCount = groupIndexes?.get(sectionKey) ?? 0
    }
    groupKeyByRowKey.set(row.rowKey, sectionKey)
    groupIndexByRowKey.set(row.rowKey, lastSectionCount)
    lastSectionCount += 1
  }
  return { groupKeyByRowKey, groupIndexByRowKey }
}
