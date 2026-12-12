import type { Repo } from '../../../../../../shared/repository/repo-types'
import { isFolderRepo } from '../../../../../../shared/repository/repo-kind'
import type {
  WorkspaceStatus,
  WorkspaceStatusDefinition,
  Worktree
} from '../../../../../../shared/worktree/types'
import type { WorkspaceSortBy as SortBy } from '../../../../../../shared/workspace-view/workspace-row-sort'
import '../../workspace-status/presentation/workspace-status'
import { getWorkspaceStatus } from '../../../../../../shared/workspace/status/workspace-statuses'
import { compareWorktreeDisplayName } from '../../../../../../shared/worktree/display-name-order'
import { getWorktreeHostIdentity } from '../../../../../../shared/worktree/host-qualified-identity'
import { isDetachedHeadWorkspace } from '../../../../../../shared/worktree/visibility/workspace-kinds'

function sortBoardWorktrees(a: Worktree, b: Worktree): number {
  return b.lastActivityAt - a.lastActivityAt || compareWorktreeDisplayName(a, b)
}

function sortManualBoardWorktrees(a: Worktree, b: Worktree): number {
  return (
    (b.manualOrder ?? b.sortOrder) - (a.manualOrder ?? a.sortOrder) ||
    compareWorktreeDisplayName(a, b)
  )
}

/** True for a git repository's primary (main) checkout, never for task worktrees, folder workspaces, or provisioned VM roots. */
export function isWorkspaceBoardPrimaryWorktree(
  worktree: Pick<Worktree, 'id' | 'isMainWorktree' | 'branch' | 'head' | 'ephemeralVmCheckoutMode'>,
  repo: Pick<Repo, 'kind'> | undefined
): boolean {
  if (
    !worktree.isMainWorktree ||
    worktree.ephemeralVmCheckoutMode === 'provisioned-root' ||
    worktree.id.startsWith('folder:')
  ) {
    return false
  }
  if (repo !== undefined) {
    return !isFolderRepo(repo)
  }
  return worktree.branch.trim() !== '' || isDetachedHeadWorkspace(worktree)
}

export function groupWorkspaceKanbanWorktrees(params: {
  worktrees: readonly Worktree[]
  visibleWorktreeIds: ReadonlySet<string>
  workspaceStatuses: readonly WorkspaceStatusDefinition[]
  sortBy: SortBy
  hideMainWorktrees?: boolean
  repoMap?: ReadonlyMap<string, Pick<Repo, 'kind'>>
}): Map<WorkspaceStatus, Worktree[]> {
  const { worktrees, visibleWorktreeIds, workspaceStatuses, sortBy, hideMainWorktrees, repoMap } =
    params
  const grouped = new Map<WorkspaceStatus, Worktree[]>(
    workspaceStatuses.map((status) => [status.id, []])
  )

  for (const worktree of worktrees) {
    if (!visibleWorktreeIds.has(getWorktreeHostIdentity(worktree))) {
      continue
    }
    if (
      hideMainWorktrees &&
      isWorkspaceBoardPrimaryWorktree(worktree, repoMap?.get(worktree.repoId))
    ) {
      continue
    }
    grouped.get(getWorkspaceStatus(worktree, workspaceStatuses))!.push(worktree)
  }

  for (const items of grouped.values()) {
    items.sort(
      sortBy === 'manual'
        ? sortManualBoardWorktrees
        : (a, b) => Number(b.isPinned) - Number(a.isPinned) || sortBoardWorktrees(a, b)
    )
  }
  return grouped
}
