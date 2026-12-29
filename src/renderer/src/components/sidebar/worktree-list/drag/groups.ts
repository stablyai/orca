import {
  ALL_GROUP_KEY,
  getProjectGroupHeaderKey,
  PINNED_GROUP_KEY
} from '../../../../../../shared/sidebar-list/sections/group-keys'
import { getNaturalWorktreeKeys } from '../listing/natural-worktree-keys'
import { workspaceRowKey } from '../listing/renderable-rows'
import { getFolderWorkspaceHostIdentity } from '../../../../../../shared/folder-workspaces/folder-workspace-worktree'
import { getWorktreeHostIdentity } from '../../../../../../shared/worktree/host-qualified-identity'
import type { HostSectionRow } from '../../../../../../shared/sidebar-list/hosts/host-section-rows'
import type { WorktreeDragGroup } from './worktree-manual-order'
import { isFolderLaneSectionKey } from '../../../../../../shared/sidebar-list/folders/folder-workspace-occurrences'

const HOST_DRAG_GROUP_SEPARATOR = '|'
const FOLDER_WORKSPACES_SECTION_PREFIX = 'folder-workspaces:'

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

/** Folder workspaces reorder only below their own project group's header, whose host-scoped key is
 * `headerGroupKey`; other sections mix folders of different groups. */
export function getFolderWorkspaceDragGroupKey(
  headerGroupKey: string | null,
  projectGroupId: string
): string | null {
  return headerGroupKey &&
    getDragGroupSectionKey(headerGroupKey) === getProjectGroupHeaderKey(projectGroupId)
    ? hostScopedDragGroupKey(
        `${FOLDER_WORKSPACES_SECTION_PREFIX}${projectGroupId}`,
        getDragGroupHostHeaderKey(headerGroupKey)
      )
    : null
}

/** These drags only reorder: no pin, status, nesting or board drop. */
export function isFolderWorkspaceDragGroupKey(groupKey: string): boolean {
  return getDragGroupSectionKey(groupKey).startsWith(FOLDER_WORKSPACES_SECTION_PREFIX)
}

/** Group members are host identities: same-id copies on two machines are separate cards to reorder.
 * Rows nested under a folder workspace group by their folder's lane, as getWorktreeDragGroupKeys keys
 * them; every other row groups under the header above it. */
export function getWorktreeDragGroups(rows: HostSectionRow[]): WorktreeDragGroup[] {
  const groups: WorktreeDragGroup[] = []
  let hostHeaderKey: string | null = null
  let currentKey: string | null = null
  let currentIds: string[] | null = null
  const laneIdsByKey = new Map<string, string[]>()
  let naturalWorktreeKeys: Set<string> | undefined
  const addToLane = (laneKey: string, identity: string): void => {
    let ids = laneIdsByKey.get(laneKey)
    if (!ids) {
      ids = []
      laneIdsByKey.set(laneKey, ids)
      groups.push({ key: laneKey, worktreeIds: ids })
    }
    ids.push(identity)
  }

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
    if (row.type === 'folder-workspace') {
      const groupKey = getFolderWorkspaceDragGroupKey(
        currentKey,
        row.folderWorkspace.projectGroupId
      )
      if (groupKey) {
        addToLane(groupKey, getFolderWorkspaceHostIdentity(row.folderWorkspace))
      }
      continue
    }
    if (
      row.type === 'imported-worktrees-card' ||
      row.type === 'new-external-worktrees-inbox' ||
      row.type === 'pending-creation' ||
      row.type === 'project-window-marker'
    ) {
      continue
    }
    const worktreeKey = getWorktreeHostIdentity(row.worktree)
    if (row.sectionKey === PINNED_GROUP_KEY) {
      naturalWorktreeKeys ??= getNaturalWorktreeKeys(rows)
      if (naturalWorktreeKeys.has(worktreeKey)) {
        continue
      }
    }
    if (isFolderLaneSectionKey(row.sectionKey)) {
      addToLane(hostScopedDragGroupKey(row.sectionKey, hostHeaderKey), worktreeKey)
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

export function getWorktreeDragGroupKeys(rows: readonly HostSectionRow[]): Map<string, string> {
  const groupKeyByRowKey = new Map<string, string>()
  let hostHeaderKey: string | null = null
  let headerGroupKey: string | null = null
  let naturalWorktreeKeys: Set<string> | undefined
  for (const row of rows) {
    if (row.type === 'host-header') {
      hostHeaderKey = row.key
      headerGroupKey = null
      continue
    }
    if (row.type === 'header') {
      headerGroupKey = hostScopedDragGroupKey(row.key, hostHeaderKey)
      continue
    }
    if (row.type === 'folder-workspace') {
      const groupKey = getFolderWorkspaceDragGroupKey(
        headerGroupKey,
        row.folderWorkspace.projectGroupId
      )
      if (groupKey) {
        groupKeyByRowKey.set(workspaceRowKey(row), groupKey)
      }
      continue
    }
    if (row.type !== 'item') {
      continue
    }
    if (row.sectionKey === PINNED_GROUP_KEY) {
      naturalWorktreeKeys ??= getNaturalWorktreeKeys(rows)
      if (naturalWorktreeKeys.has(getWorktreeHostIdentity(row.worktree))) {
        continue
      }
    }
    groupKeyByRowKey.set(
      row.rowKey,
      hostScopedDragGroupKey(row.sectionKey || ALL_GROUP_KEY, hostHeaderKey)
    )
  }
  return groupKeyByRowKey
}
