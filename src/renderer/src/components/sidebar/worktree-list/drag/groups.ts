import { PINNED_GROUP_KEY } from '../../../../../../shared/sidebar-list/sections/group-keys'
import { getNaturalWorktreeKeys } from '../listing/natural-worktree-keys'
import { getWorktreeHostIdentity } from '../../../../../../shared/worktree/host-qualified-identity'
import type { HostSectionRow } from '../../../../../../shared/sidebar-list/hosts/host-section-rows'
import type { WorktreeDragGroup } from './worktree-manual-order'
import { isFolderLaneSectionKey } from '../../../../../../shared/sidebar-list/folders/folder-workspace-occurrences'

/** Under host sections a row drags only within its own host's part of its section. */
export function hostScopedDragKey(sectionKey: string, hostHeaderKey: string | null): string {
  return hostHeaderKey ? `${sectionKey}::${hostHeaderKey}` : sectionKey
}

/** Group members are host identities: same-id copies on two machines are separate cards to reorder.
 * Rows nested under a folder workspace group by their folder's lane, as getWorktreeDragIndexes keys
 * them; every other row groups under the header above it. */
export function getWorktreeDragGroups(rows: HostSectionRow[]): WorktreeDragGroup[] {
  const groups: WorktreeDragGroup[] = []
  let currentKey: string | null = null
  let currentIds: string[] | null = null
  let folderLaneIds: Map<string, string[]> | undefined
  let headerlessIds: Map<string, string[]> | undefined
  let hostHeaderKey: string | null = null
  let naturalWorktreeKeys: Set<string> | undefined

  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i]
    if (row.type === 'header') {
      currentKey = row.key
      currentIds = null
      continue
    }
    if (row.type === 'host-header') {
      hostHeaderKey = row.key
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
    if (row.sectionKey === PINNED_GROUP_KEY) {
      naturalWorktreeKeys ??= getNaturalWorktreeKeys(rows)
      if (naturalWorktreeKeys.has(worktreeKey)) {
        continue
      }
    }
    if (isFolderLaneSectionKey(row.sectionKey)) {
      folderLaneIds ??= new Map<string, string[]>()
      let ids = folderLaneIds.get(row.sectionKey)
      if (!ids) {
        ids = []
        folderLaneIds.set(row.sectionKey, ids)
        groups.push({ key: row.sectionKey, worktreeIds: ids })
      }
      ids.push(worktreeKey)
      continue
    }
    // Group by Host draws no lane headers, so each row drags within its own section.
    if (currentKey === null) {
      const key = hostScopedDragKey(row.sectionKey, hostHeaderKey)
      headerlessIds ??= new Map<string, string[]>()
      let ids = headerlessIds.get(key)
      if (!ids) {
        ids = []
        headerlessIds.set(key, ids)
        groups.push({ key, worktreeIds: ids })
      }
      ids.push(worktreeKey)
      continue
    }
    if (!currentIds) {
      currentIds = []
      groups.push({ key: currentKey, worktreeIds: currentIds })
    }
    currentIds.push(worktreeKey)
  }

  return groups
}

export function getWorktreeDragIndexes(rows: readonly HostSectionRow[]): {
  groupKeyByRowKey: Map<string, string>
  groupIndexByRowKey: Map<string, number>
} {
  const groupKeyByRowKey = new Map<string, string>()
  const groupIndexByRowKey = new Map<string, number>()
  let groupIndexes: Map<string, number> | undefined
  let lastSectionKey: string | undefined
  let lastSectionCount = 0
  let naturalWorktreeKeys: Set<string> | undefined
  let hostHeaderKey: string | null = null
  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i]
    if (row.type === 'host-header') {
      hostHeaderKey = row.key
      continue
    }
    if (row.type === 'header') {
      if (lastSectionKey !== undefined && lastSectionKey !== row.key) {
        ;(groupIndexes ??= new Map()).set(lastSectionKey, lastSectionCount)
      }
      lastSectionKey = row.key
      lastSectionCount = 0
      groupIndexes?.set(row.key, 0)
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
    const sectionKey = hostScopedDragKey(row.sectionKey, hostHeaderKey)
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
