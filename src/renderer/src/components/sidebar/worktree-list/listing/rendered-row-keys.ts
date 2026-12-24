import { workspaceRowKey } from './renderable-rows'
import { folderWorkspaceKey } from '../../../../../../shared/workspace/identity/workspace-scope'
import type { HostSectionRow } from '../../../../../../shared/sidebar-list/hosts/host-section-rows'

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
      if (
        row.rowKey === rowKey ||
        (row.inlineProjectName !== undefined && row.sectionKey === rowKey)
      ) {
        return true
      }
    } else if (row.type === 'folder-workspace') {
      if (
        workspaceRowKey(row) === rowKey ||
        folderWorkspaceKey(row.folderWorkspace.id) === rowKey
      ) {
        return true
      }
    } else if (row.type === 'pending-creation') {
      if (`pending:${row.creationId}` === rowKey) {
        return true
      }
    } else if (
      (row.type === 'imported-worktrees-card' ||
        row.type === 'new-external-worktrees-inbox' ||
        row.type === 'project-window-marker') &&
      row.key === rowKey
    ) {
      return true
    }
  }
  return false
}
