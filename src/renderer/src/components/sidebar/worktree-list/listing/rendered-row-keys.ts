import { getFolderWorkspaceHostIdentity } from '../../../../../../shared/folder-workspaces/folder-workspace-worktree'
import { folderWorkspaceKey } from '../../../../../../shared/workspace/identity/workspace-scope'
import type { HostSectionRow } from '../../../../../../shared/sidebar-list/hosts/host-section-rows'
import { getRenderRowSidebarKey } from '../navigation/render-row-lookup'

export function hasRenderedSidebarRowKey(
  sectionRows: readonly HostSectionRow[],
  rowKey: string
): boolean {
  for (let i = 0; i < sectionRows.length; i += 1) {
    const row = sectionRows[i]
    if (row.type === 'header') {
      if (row.key === rowKey) {
        return true
      }
    } else if (row.type === 'item') {
      if (row.rowKey === rowKey) {
        return true
      }
    } else if (row.type === 'folder-workspace') {
      if (
        getFolderWorkspaceHostIdentity(row.folderWorkspace) === rowKey ||
        folderWorkspaceKey(row.folderWorkspace.id) === rowKey
      ) {
        return true
      }
    } else if (row.type === 'pending-creation') {
      if (`pending:${row.creationId}` === rowKey) {
        return true
      }
    } else if (
      (row.type === 'imported-worktrees-card' || row.type === 'new-external-worktrees-inbox') &&
      row.key === rowKey
    ) {
      return true
    }
  }
  return false
}

export function collectRenderedSidebarRowKeys(sectionRows: readonly HostSectionRow[]): Set<string> {
  const keys = new Set<string>()
  for (const row of sectionRows) {
    // Why the shared lookup: reveal matches rows by the same key, so the two cannot drift.
    const key = getRenderRowSidebarKey(row)
    if (key !== null) {
      keys.add(key)
    }
    if (row.type === 'folder-workspace') {
      // Why: reveal requests name a folder row by host identity or bare key, not its section-scoped key.
      keys.add(getFolderWorkspaceHostIdentity(row.folderWorkspace))
      keys.add(folderWorkspaceKey(row.folderWorkspace.id))
    }
  }
  return keys
}
