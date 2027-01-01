import {
  getWorktreeExecutionHostId,
  type ExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import { getFolderWorkspaceWorktree } from '../../../../../../shared/folder-workspaces/folder-workspace-worktree'
import type { HostSectionRow } from '../../../../../../shared/sidebar-list/hosts/host-section-rows'
import type { PinnedWorktreeDisplayPolicy } from '../../../../../../shared/sidebar-list/row-types'
import type { Worktree } from '../../../../../../shared/worktree/types'
import {
  isPinnedWorktreeRow,
  isWorkspaceItemRow,
  workspaceRowIdentity,
  type WorkspaceItemRow
} from '../listing/renderable-rows'

export type NeighborWorkspaceRow = { worktree: Worktree; hostId: ExecutionHostId }

function toNeighbor(row: WorkspaceItemRow): NeighborWorkspaceRow {
  const worktree =
    row.type === 'item' ? row.worktree : getFolderWorkspaceWorktree(row.folderWorkspace)
  return {
    worktree,
    hostId: getWorktreeExecutionHostId(worktree, row.type === 'item' ? row.repo : undefined)
  }
}

function sameWorkspace(a: WorkspaceItemRow, b: WorkspaceItemRow): boolean {
  // Compare the raw ids first: building both host identities for every row pair is the cost to avoid.
  const sameId =
    a.type === 'item'
      ? b.type === 'item' && a.worktree.id === b.worktree.id
      : b.type !== 'item' && a.folderWorkspace.id === b.folderWorkspace.id
  return sameId && workspaceRowIdentity(a) === workspaceRowIdentity(b)
}

/** Whether keyboard steps stop on this row, by the rules of `forEachRenderedWorkspaceRow`. */
function isCycleStop(
  rows: readonly HostSectionRow[],
  index: number,
  row: WorkspaceItemRow,
  pinnedDisplayPolicy: PinnedWorktreeDisplayPolicy
): boolean {
  const pinnedYields = pinnedDisplayPolicy !== 'single-location'
  const pinned = isPinnedWorktreeRow(row)
  for (let other = 0; other < rows.length; other++) {
    const candidate = rows[other]
    if (other === index || !isWorkspaceItemRow(candidate) || !sameWorkspace(row, candidate)) {
      continue
    }
    if (pinnedYields && pinned !== isPinnedWorktreeRow(candidate)) {
      if (pinned) {
        return false
      }
    } else if (other < index) {
      return false
    }
  }
  return true
}

/** The rows one keyboard step above and below the active workspace, without listing every row. */
export function findNeighborWorkspaceRows(args: {
  rows: readonly HostSectionRow[]
  pinnedDisplayPolicy: PinnedWorktreeDisplayPolicy
  activeWorktreeId: string
  activeWorkspaceExecutionHostId: ExecutionHostId | null
}): NeighborWorkspaceRow[] {
  const { rows, pinnedDisplayPolicy, activeWorktreeId, activeWorkspaceExecutionHostId } = args
  let activeIndex = -1
  for (let index = 0; index < rows.length && activeIndex === -1; index++) {
    const row = rows[index]
    if (!isWorkspaceItemRow(row)) {
      continue
    }
    if (row.type === 'item' && row.worktree.id !== activeWorktreeId) {
      continue
    }
    const { worktree, hostId } = toNeighbor(row)
    if (
      worktree.id === activeWorktreeId &&
      (!activeWorkspaceExecutionHostId || hostId === activeWorkspaceExecutionHostId) &&
      isCycleStop(rows, index, row, pinnedDisplayPolicy)
    ) {
      activeIndex = index
    }
  }
  const neighbors: NeighborWorkspaceRow[] = []
  for (const step of [-1, 1]) {
    // A hidden active row enters from the end that matches the direction.
    const start = activeIndex === -1 ? (step === 1 ? -1 : rows.length) : activeIndex
    for (let moved = 1; moved <= rows.length; moved++) {
      const index = (start + step * moved + 2 * rows.length) % rows.length
      const row = rows[index]
      if (isWorkspaceItemRow(row) && isCycleStop(rows, index, row, pinnedDisplayPolicy)) {
        neighbors.push(toNeighbor(row))
        break
      }
    }
  }
  return neighbors
}
