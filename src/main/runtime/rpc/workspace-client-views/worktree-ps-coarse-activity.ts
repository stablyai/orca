import type { RuntimeWorktreePsResult } from '../../../../shared/worktree/catalog/runtime-worktree-contracts'
import {
  compareWorktreePs,
  type WorktreePsRank
} from '../../workspaces/process-listing/runtime-worktree-status-projection'
import {
  isSortedWorktreePsRows,
  markSortedWorktreePsRows
} from '../../workspaces/process-listing/worktree-ps-row-identity'

// Why: mobile reads lastOutputAt only to rank rows; a 30 s floor bounds activity-driven resends to one per bucket.
const COARSE_LAST_OUTPUT_AT_MS = 30_000

function coarseLastOutputAt(lastOutputAt: number): number {
  return Math.floor(lastOutputAt / COARSE_LAST_OUTPUT_AT_MS) * COARSE_LAST_OUTPUT_AT_MS
}

/** Blanks what moves on every PTY chunk: `preview` and sub-bucket `lastOutputAt`. */
export function coarsenWorktreePsActivity(
  result: RuntimeWorktreePsResult
): RuntimeWorktreePsResult {
  const rows = result.worktrees
  const len = rows.length
  const wasSorted = isSortedWorktreePsRows(rows)
  let out: RuntimeWorktreePsResult['worktrees'] | null = null
  let modifiedLastOutputIndices: number[] | null = null
  for (let i = 0; i < len; i += 1) {
    const row = rows[i]
    const coarseLast = row.lastOutputAt === null ? null : coarseLastOutputAt(row.lastOutputAt)
    const lastChanged = coarseLast !== row.lastOutputAt
    if (row.preview !== '' || lastChanged) {
      out ??= rows.slice()
      out[i] = { ...row, preview: '', lastOutputAt: coarseLast }
      if (lastChanged) {
        modifiedLastOutputIndices ??= []
        modifiedLastOutputIndices.push(i)
      }
    }
  }
  if (out === null) {
    if (wasSorted) {
      return result
    }
    const sorted = rows.slice().sort(compareWorktreePs)
    markSortedWorktreePsRows(sorted)
    return { ...result, worktrees: sorted }
  }
  let needsSort = !wasSorted
  if (!needsSort && modifiedLastOutputIndices !== null) {
    // Only indices whose lastOutputAt moved can create an adjacent inversion in an already-sorted list.
    for (const idx of modifiedLastOutputIndices) {
      if (
        (idx > 0 && compareWorktreePs(out[idx - 1], out[idx]) > 0) ||
        (idx + 1 < len && compareWorktreePs(out[idx], out[idx + 1]) > 0)
      ) {
        needsSort = true
        break
      }
    }
  }
  if (needsSort) {
    out.sort(compareWorktreePs)
  }
  markSortedWorktreePsRows(out)
  return { ...result, worktrees: out }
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
