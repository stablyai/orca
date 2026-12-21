import { getFolderWorkspaceRowNavigationKey } from '../../../../../../shared/sidebar-list/sections/row-builders'
import { getFolderWorkspaceHostIdentity } from '../../../../../../shared/folder-workspaces/folder-workspace-worktree'
import { getWorktreeHostIdentity } from '../../../../../../shared/worktree/host-qualified-identity'
import { PINNED_GROUP_KEY } from '../../../../../../shared/sidebar-list/sections/group-keys'
import type { HostSectionRow } from '../../../../../../shared/sidebar-list/hosts/host-section-rows'
import type { RenderRow } from './render-row'

export type WorktreeItemRow = Extract<HostSectionRow, { type: 'item' }>
export type FolderWorkspaceItemRow = Extract<HostSectionRow, { type: 'folder-workspace' }>

export function isWorktreeItemRow(row: HostSectionRow): row is WorktreeItemRow {
  return row.type === 'item'
}

export type WorkspaceItemRow = WorktreeItemRow | FolderWorkspaceItemRow

export function isWorkspaceItemRow(row: HostSectionRow): row is WorkspaceItemRow {
  return row.type === 'item' || row.type === 'folder-workspace'
}

export function isPinnedWorktreeRow(row: WorkspaceItemRow): boolean {
  return row.type === 'item' ? row.sectionKey === PINNED_GROUP_KEY : row.pinnedRowKey !== undefined
}

export function workspaceRowIdentity(row: WorkspaceItemRow): string {
  return row.type === 'item'
    ? getWorktreeHostIdentity(row.worktree)
    : getFolderWorkspaceHostIdentity(row.folderWorkspace)
}

/** One selectable workspace can have two mounted options. Natural folders keep their existing key. */
export function workspaceRowKey(row: WorkspaceItemRow): string {
  return row.type === 'item'
    ? row.rowKey
    : (row.pinnedRowKey ?? getFolderWorkspaceRowNavigationKey(row))
}

// Each visible workspace owns a measured virtual slot, including expanded descendants.
export function buildRenderableRows(rows: HostSectionRow[]): RenderRow[] {
  return rows
}
