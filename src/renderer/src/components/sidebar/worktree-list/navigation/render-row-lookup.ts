import { folderWorkspaceKey } from '../../../../../../shared/workspace/identity/workspace-scope'
import { getFolderWorkspaceHostIdentity } from '../../../../../../shared/folder-workspaces/folder-workspace-worktree'
import {
  getWorktreeExecutionHostId,
  type ExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'

import type { Worktree } from '../../../../../../shared/worktree/types'
import {
  composeWorktreeHostIdentity,
  getWorktreeHostIdentity
} from '../../../../../../shared/worktree/host-qualified-identity'
import type { RenderRow } from '../listing/render-row'
import type { PinnedWorktreeDisplayPolicy } from '../../../../../../shared/sidebar-list/row-types'
import {
  isPinnedWorktreeRow,
  isWorkspaceItemRow,
  workspaceRowIdentity,
  workspaceRowKey,
  type WorkspaceItemRow,
  type WorktreeItemRow
} from '../listing/renderable-rows'

export function getRenderRowSidebarKey(row: RenderRow): string | null {
  if (row.type === 'header') {
    return row.key
  }
  if (isWorkspaceItemRow(row)) {
    return workspaceRowKey(row)
  }
  if (row.type === 'pending-creation') {
    return `pending:${row.creationId}`
  }
  if (row.type === 'imported-worktrees-card') {
    return row.key
  }
  if (row.type === 'new-external-worktrees-inbox') {
    return row.key
  }
  return null
}

export function rowKeyMatchesRenderRow(row: RenderRow, rowKey: string): boolean {
  if (row.type === 'folder-workspace' && rowKey === folderWorkspaceKey(row.folderWorkspace.id)) {
    return true
  }
  return getRenderRowSidebarKey(row) === rowKey
}

/** The row a sidebar key reveals: a merged Compact tree header has no height, so its workspace row stands in. */
export function findRevealRow(
  rows: readonly RenderRow[],
  rowKey: string
): { index: number; rowKey: string } | null {
  const index = rows.findIndex((row) => rowKeyMatchesRenderRow(row, rowKey))
  if (index === -1) {
    return null
  }
  const row = rows[index]
  const shown = row.type === 'header' && row.treeRow === 'merged' ? rows[index + 1] : undefined
  const shownKey = shown && getRenderRowSidebarKey(shown)
  return shownKey ? { index: index + 1, rowKey: shownKey } : { index, rowKey }
}

function itemMatchesWorktree(
  item: WorktreeItemRow,
  worktreeId: string,
  executionHostId?: ExecutionHostId
): boolean {
  // Hostless matching is presentation-only legacy fallback; it never routes a workspace action.
  return (
    item.worktree.id === worktreeId &&
    (executionHostId === undefined ||
      getWorktreeExecutionHostId(item.worktree, item.repo) === executionHostId)
  )
}

export function renderRowContainsWorktree(
  row: RenderRow,
  worktreeId: string | null,
  executionHostId?: ExecutionHostId
): boolean {
  if (worktreeId === null) {
    return false
  }
  if (row.type === 'folder-workspace') {
    return (
      folderWorkspaceKey(row.folderWorkspace.id) === worktreeId &&
      (executionHostId === undefined ||
        getFolderWorkspaceHostIdentity(row.folderWorkspace) ===
          composeWorktreeHostIdentity(executionHostId, worktreeId))
    )
  }
  return row.type === 'item' && itemMatchesWorktree(row, worktreeId, executionHostId)
}

// Prefer the natural group over a pinned duplicate when both are rendered.
function preferredRowIndex(
  rows: readonly RenderRow[],
  policy: PinnedWorktreeDisplayPolicy,
  matches: (row: WorkspaceItemRow) => boolean
): number {
  let fallbackIndex = -1
  for (let index = 0; index < rows.length; index++) {
    const row = rows[index]
    if (!isWorkspaceItemRow(row) || !matches(row)) {
      continue
    }
    if (policy === 'single-location' || !isPinnedWorktreeRow(row)) {
      return index
    }
    if (fallbackIndex === -1) {
      fallbackIndex = index
    }
  }
  return fallbackIndex
}

export function findPreferredRenderRowIndexForWorktree(
  renderRows: readonly RenderRow[],
  worktreeId: string,
  pinnedDisplayPolicy: PinnedWorktreeDisplayPolicy
): number {
  return preferredRowIndex(renderRows, pinnedDisplayPolicy, (row) =>
    renderRowContainsWorktree(row, worktreeId)
  )
}

export function findPreferredRenderRowIndexForWorktreeIdentity(
  renderRows: readonly RenderRow[],
  worktree: Pick<Worktree, 'id' | 'hostId'>,
  pinnedDisplayPolicy: PinnedWorktreeDisplayPolicy
): number {
  const identity = getWorktreeHostIdentity(worktree)
  return preferredRowIndex(renderRows, pinnedDisplayPolicy, (row) =>
    row.type === 'folder-workspace' && !worktree.hostId
      ? folderWorkspaceKey(row.folderWorkspace.id) === worktree.id
      : workspaceRowIdentity(row) === identity
  )
}
