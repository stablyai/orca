import type { Worktree } from './workspace-list-types'
import type { WorktreeStatus } from '../../../../src/shared/worktree/row-display/worktree-status-rollup'
import type { WorkspaceSortBy } from '../../../../src/shared/workspace-view/workspace-view-options'
import {
  buildWorkspaceRowComparator,
  recentActivityWithCreateGrace
} from '../../../../src/shared/workspace-view/workspace-row-sort'
import {
  compareCodePoints,
  compareSidebarText
} from '../../../../src/shared/sidebar-list/sorting/text-order'
import { folderWorkspaceActivityAt } from '../../../../src/shared/sidebar-list/folders/folder-workspace-order'
import { getWorktreeRowIdentity } from '../row-presentation/worktree-host-row-identity'
import { isFolderWorkspace } from './folder-workspace-lane-order'
import {
  compareSmartStamps,
  type StampOrderRow
} from '../../../../src/shared/sidebar-list/sorting/stamp-order'

function finiteOr(value: number | undefined, fallback: number): number {
  return value !== undefined && Number.isFinite(value) ? value : fallback
}

function getManualSortRank(worktree: Worktree): number | null {
  const rank = worktree.manualOrder ?? worktree.sortOrder
  return typeof rank === 'number' && Number.isFinite(rank) ? rank : null
}

// Folder workspaces belong to no repo, so Project order falls back to their names, as on desktop.
const repoSortLabel = (w: Worktree): string => (isFolderWorkspace(w) ? '' : w.repo)

export function sortActivityAt(w: Worktree): number {
  const lastActivityAt = finiteOr(w.lastActivityAt, 0)
  if (isFolderWorkspace(w)) {
    return folderWorkspaceActivityAt(lastActivityAt, w.createdAt)
  }
  // Host metadata can carry a recorded creation time with a zero activity stamp; do not sort that row at epoch.
  return lastActivityAt > 0 ? lastActivityAt : finiteOr(w.createdAt, 0)
}

function stampRow(worktree: Worktree): StampOrderRow {
  return {
    lastActivityAt: sortActivityAt(worktree),
    smartTier: worktree.smartTier,
    smartAt: worktree.smartAt,
    isUnread: worktree.unread
  }
}

export function hostSortsByStamps(worktrees: readonly Worktree[]): boolean {
  return worktrees.some((worktree) => worktree.sortedByStamps)
}

const AGENT_ATTENTION_STATUS_ORDER = { permission: 0, working: 1, done: 2, active: 3, inactive: 4 }

export function sortWorktrees(
  worktrees: Worktree[],
  mode: WorkspaceSortBy,
  now = Date.now(),
  // Read from the unfiltered list, so a filter never switches the algorithm.
  byStamps = hostSortsByStamps(worktrees)
): Worktree[] {
  // A stamping host decides the order; rows from an older one rest by Recent among them.
  if (byStamps) {
    return [...worktrees].sort(
      buildWorkspaceRowComparator<Worktree>(mode, {
        label: (w) => w.displayName,
        identity: getWorktreeRowIdentity,
        repoLabel: repoSortLabel,
        recentActivity: sortActivityAt,
        manualRank: getManualSortRank,
        compareSmart: (a, b) => compareSmartStamps(stampRow(a), stampRow(b))
      })
    )
  }
  // Match desktop's effectiveRecentActivity: terminal output never counts as activity.
  const recentActivity = (w: Worktree): number =>
    recentActivityWithCreateGrace(sortActivityAt(w), w.createdAt, now)
  // A folder workspace's sortOrder is its creation time; the desktop saves smart ranks for worktrees only.
  const savedSmartRank = (w: Worktree): number =>
    isFolderWorkspace(w) ? 0 : finiteOr(w.sortOrder, 0)
  const compareRecent = (a: Worktree, b: Worktree): number =>
    recentActivity(b) - recentActivity(a) ||
    compareSidebarText(a.displayName, b.displayName) ||
    compareCodePoints(getWorktreeRowIdentity(a), getWorktreeRowIdentity(b))
  return [...worktrees].sort(
    buildWorkspaceRowComparator<Worktree>(mode, {
      label: (w) => w.displayName,
      identity: getWorktreeRowIdentity,
      repoLabel: repoSortLabel,
      recentActivity,
      manualRank: getManualSortRank,
      compareSmart: (a, b) => {
        const aRank = savedSmartRank(a)
        const bRank = savedSmartRank(b)
        if (aRank !== bRank) {
          return bRank - aRank
        }
        if (aRank !== 0) {
          return 0
        }
        // Headless hosts lack desktop smart ranks; fall back to attention then recency.
        return (
          AGENT_ATTENTION_STATUS_ORDER[getWorktreeStatus(a)] -
            AGENT_ATTENTION_STATUS_ORDER[getWorktreeStatus(b)] || compareRecent(a, b)
        )
      }
    })
  )
}

type WorktreeStatusInputs = Pick<
  Worktree,
  'hasHostSidebarActivity' | 'status' | 'liveTerminalCount' | 'sidebarStatus'
>

export function getWorktreeStatus(
  w: WorktreeStatusInputs
): 'working' | 'active' | 'permission' | 'done' | 'inactive' {
  // Match desktop sidebar activity; retained/background PTYs alone must not imply an active workspace.
  if (w.hasHostSidebarActivity === false) {
    return 'inactive'
  }
  if (w.status && w.status !== 'inactive') {
    return w.status
  }
  if (w.hasHostSidebarActivity === true) {
    return 'active'
  }
  if (w.status) {
    return w.status
  }
  if (w.liveTerminalCount > 0) {
    return 'active'
  }
  return 'inactive'
}

// Only the host sees agent verdicts; older hosts omit sidebarStatus, and activity stays the phone's rule above.
const HOST_VERDICT_DOT_STATUSES: ReadonlySet<string> = new Set<WorktreeStatus>([
  'permission',
  'failed',
  'working',
  'monitoring',
  'unconfirmed',
  'interrupted',
  'done'
])

function isHostVerdictDotStatus(value: string | undefined): value is WorktreeStatus {
  return value !== undefined && HOST_VERDICT_DOT_STATUSES.has(value)
}

/** A row from the phone's store has its agent state stripped; only a live read fills its dot. */
export function hasWorktreeAgentState(w: WorktreeStatusInputs): boolean {
  return (
    w.status !== undefined ||
    w.sidebarStatus !== undefined ||
    w.hasHostSidebarActivity !== undefined
  )
}

export function getWorktreeDotStatus(w: WorktreeStatusInputs): WorktreeStatus {
  return isHostVerdictDotStatus(w.sidebarStatus) ? w.sidebarStatus : getWorktreeStatus(w)
}
