import type { RuntimeWorktreePsResult } from '../../../../shared/worktree/catalog/runtime-worktree-contracts'
import {
  compareWorktreePs,
  type WorktreePsRank
} from '../../workspaces/process-listing/runtime-worktree-status-projection'

// Why: mobile reads lastOutputAt only to rank rows; a 30 s floor bounds activity-driven resends to one per bucket.
const COARSE_LAST_OUTPUT_AT_MS = 30_000

function coarseLastOutputAt(lastOutputAt: number): number {
  return Math.floor(lastOutputAt / COARSE_LAST_OUTPUT_AT_MS) * COARSE_LAST_OUTPUT_AT_MS
}

/** Blanks what moves on every PTY chunk: `preview` and sub-bucket `lastOutputAt`. */
export function coarsenWorktreePsActivity(
  result: RuntimeWorktreePsResult
): RuntimeWorktreePsResult {
  return {
    ...result,
    worktrees: result.worktrees
      .map((row) => ({
        ...row,
        preview: '',
        lastOutputAt: row.lastOutputAt === null ? null : coarseLastOutputAt(row.lastOutputAt)
      }))
      // Why: rows ranked by raw lastOutputAt would trade places inside one bucket and move the id.
      .sort(compareWorktreePs)
  }
}

/** The same for a paired server's relayed rows: loose, and an older server may omit any field. */
export function coarsenRelayedWorktreePsRows<Row extends Record<string, unknown>>(
  rows: readonly Row[]
): Row[] {
  return rows
    .map((row) => {
      const lastOutputAt =
        typeof row.lastOutputAt === 'number' && Number.isFinite(row.lastOutputAt)
          ? coarseLastOutputAt(row.lastOutputAt)
          : null
      const rank: WorktreePsRank = {
        isPinned: row.isPinned === true,
        unread: row.unread === true,
        hasHostSidebarActivity: row.hasHostSidebarActivity === true,
        lastOutputAt,
        liveTerminalCount:
          typeof row.liveTerminalCount === 'number' && Number.isFinite(row.liveTerminalCount)
            ? row.liveTerminalCount
            : 0,
        path:
          typeof row.path === 'string'
            ? row.path
            : typeof row.worktreeId === 'string'
              ? row.worktreeId
              : ''
      }
      const moved = lastOutputAt !== null && lastOutputAt !== row.lastOutputAt
      const hasPreview = typeof row.preview === 'string' && row.preview !== ''
      return {
        rank,
        row:
          moved || hasPreview
            ? { ...row, ...(hasPreview ? { preview: '' } : {}), ...(moved ? { lastOutputAt } : {}) }
            : row
      }
    })
    .sort((left, right) => compareWorktreePs(left.rank, right.rank))
    .map((entry) => entry.row)
}
