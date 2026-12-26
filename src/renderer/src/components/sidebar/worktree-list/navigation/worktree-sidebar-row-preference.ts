import { getFolderWorkspaceWorktree } from '../../../../../../shared/folder-workspaces/folder-workspace-worktree'
import {
  isPinnedWorktreeRow,
  isWorkspaceItemRow,
  workspaceRowIdentity,
  workspaceRowKey
} from '../listing/renderable-rows'
import type { HostSectionRow } from '../../../../../../shared/sidebar-list/hosts/host-section-rows'
import type {
  PinnedWorktreeDisplayPolicy,
  ProjectWindowMarkerRow,
  WorktreeRow
} from '../../../../../../shared/sidebar-list/row-types'

export type RenderedWorkspaceRow = Pick<WorktreeRow, 'worktree' | 'repo' | 'rowKey'>

export function forEachRenderedWorkspaceRow(
  rows: readonly HostSectionRow[],
  pinnedDisplayPolicy: PinnedWorktreeDisplayPolicy,
  visitItem: (row: WorktreeRow) => void,
  visitFolderWorkspace: (row: Extract<HostSectionRow, { type: 'folder-workspace' }>) => void,
  visitProjectMarker?: (row: ProjectWindowMarkerRow) => void
): void {
  let nonPinnedIdentities: Set<string> | null = null
  if (pinnedDisplayPolicy !== 'single-location') {
    let hasPinned = false
    for (const row of rows) {
      if (isWorkspaceItemRow(row) && isPinnedWorktreeRow(row)) {
        hasPinned = true
        break
      }
    }
    if (hasPinned) {
      nonPinnedIdentities = new Set<string>()
      for (const row of rows) {
        if (isWorkspaceItemRow(row) && !isPinnedWorktreeRow(row)) {
          nonPinnedIdentities.add(workspaceRowIdentity(row))
        }
      }
    }
  }

  const emitted = new Set<string>()
  for (const row of rows) {
    if (isWorkspaceItemRow(row)) {
      const identity = workspaceRowIdentity(row)
      if (
        nonPinnedIdentities !== null &&
        isPinnedWorktreeRow(row) &&
        nonPinnedIdentities.has(identity)
      ) {
        continue
      }
      if (emitted.has(identity)) {
        continue
      }
      emitted.add(identity)
      if (row.type === 'item') {
        visitItem(row)
      } else {
        visitFolderWorkspace(row)
      }
    } else if (row.type === 'project-window-marker' && visitProjectMarker) {
      visitProjectMarker(row)
    }
  }
}

export function getRenderedWorkspaceRowsInSidebarOrder(
  rows: readonly HostSectionRow[],
  pinnedDisplayPolicy: PinnedWorktreeDisplayPolicy
): RenderedWorkspaceRow[] {
  const renderedRows: RenderedWorkspaceRow[] = []
  forEachRenderedWorkspaceRow(
    rows,
    pinnedDisplayPolicy,
    (row) => {
      renderedRows.push({ worktree: row.worktree, repo: row.repo, rowKey: row.rowKey })
    },
    (row) => {
      renderedRows.push({
        worktree: getFolderWorkspaceWorktree(row.folderWorkspace),
        repo: undefined,
        rowKey: workspaceRowKey(row)
      })
    }
  )
  return renderedRows
}
