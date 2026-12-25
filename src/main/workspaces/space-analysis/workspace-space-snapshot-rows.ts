import { readFile } from 'node:fs/promises'
import { isSyntheticOtherWorkspaceSpaceItem } from '../../../shared/workspace-disk-space/workspace-space-compaction'
import type { ExecutionHostId } from '../../../shared/execution-host/execution-host'
import type {
  WorkspaceSpaceAnalysis,
  WorkspaceSpaceWorktree
} from '../../../shared/workspace-disk-space/workspace-space-types'

export const WORKSPACE_SPACE_SNAPSHOT_VERSION = 2

export async function readRawSnapshotJsonForPrune(
  file: string
): Promise<{ status: 'ok'; parsed: unknown } | { status: 'error' }> {
  try {
    return { status: 'ok', parsed: JSON.parse(await readFile(file, 'utf-8')) }
  } catch (error) {
    return error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT'
      ? { status: 'ok', parsed: null }
      : { status: 'error' }
  }
}

function analysisRepoKey(entry: { repoId: string; executionHostId?: ExecutionHostId }): string {
  return JSON.stringify([entry.executionHostId, entry.repoId])
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function isPersistableWorktreeRow(value: unknown): value is WorkspaceSpaceWorktree {
  return (
    isRecord(value) &&
    typeof value.worktreeId === 'string' &&
    typeof value.repoId === 'string' &&
    (value.executionHostId === undefined || typeof value.executionHostId === 'string') &&
    typeof value.status === 'string' &&
    typeof value.sizeBytes === 'number' &&
    typeof value.reclaimableBytes === 'number' &&
    Array.isArray(value.topLevelItems)
  )
}

function isWorkspaceSpaceAnalysis(value: unknown): value is WorkspaceSpaceAnalysis {
  return (
    isRecord(value) &&
    typeof value.scannedAt === 'number' &&
    typeof value.totalSizeBytes === 'number' &&
    Array.isArray(value.repos) &&
    Array.isArray(value.worktrees) &&
    value.worktrees.every(isPersistableWorktreeRow)
  )
}

export function parseWorkspaceSpaceSnapshot(parsed: unknown): WorkspaceSpaceAnalysis | null {
  if (
    !isRecord(parsed) ||
    parsed.version !== WORKSPACE_SPACE_SNAPSHOT_VERSION ||
    !isWorkspaceSpaceAnalysis(parsed.analysis)
  ) {
    return null
  }
  return parsed.analysis
}

// Cached views need totals only; omit per-directory rows to keep large-fleet snapshots small.
export function stripTopLevelItems(analysis: WorkspaceSpaceAnalysis): WorkspaceSpaceAnalysis {
  return {
    ...analysis,
    worktrees: analysis.worktrees.map((row) => {
      const realItems = row.topLevelItems.filter(
        (item) => !isSyntheticOtherWorkspaceSpaceItem(item, row.omittedTopLevelItemCount)
      )
      return {
        ...row,
        topLevelItems: [],
        omittedTopLevelItemCount: row.omittedTopLevelItemCount + realItems.length,
        omittedTopLevelSizeBytes:
          row.omittedTopLevelSizeBytes + realItems.reduce((sum, item) => sum + item.sizeBytes, 0)
      }
    })
  }
}

export function withoutWorktreeRows(
  analysis: WorkspaceSpaceAnalysis,
  shouldRemove: (row: WorkspaceSpaceWorktree) => boolean
): WorkspaceSpaceAnalysis {
  const worktrees: WorkspaceSpaceWorktree[] = []
  const removedByRepo = new Map<
    string,
    {
      worktreeCount: number
      scannedWorktreeCount: number
      unavailableWorktreeCount: number
      totalSizeBytes: number
      reclaimableBytes: number
    }
  >()
  let removedCount = 0
  let scannedDelta = 0
  let unavailableDelta = 0
  let totalSizeDelta = 0
  let reclaimableDelta = 0

  for (const row of analysis.worktrees) {
    if (!shouldRemove(row)) {
      worktrees.push(row)
      continue
    }
    const scanned = row.status === 'ok' ? 1 : 0
    const unavailable = row.status === 'ok' ? 0 : 1
    removedCount += 1
    scannedDelta += scanned
    unavailableDelta += unavailable
    totalSizeDelta += row.sizeBytes
    reclaimableDelta += row.reclaimableBytes
    const key = analysisRepoKey(row)
    const delta = removedByRepo.get(key) ?? {
      worktreeCount: 0,
      scannedWorktreeCount: 0,
      unavailableWorktreeCount: 0,
      totalSizeBytes: 0,
      reclaimableBytes: 0
    }
    delta.worktreeCount += 1
    delta.scannedWorktreeCount += scanned
    delta.unavailableWorktreeCount += unavailable
    delta.totalSizeBytes += row.sizeBytes
    delta.reclaimableBytes += row.reclaimableBytes
    removedByRepo.set(key, delta)
  }
  if (removedCount === 0) {
    return analysis
  }
  return {
    ...analysis,
    worktrees,
    worktreeCount: Math.max(0, analysis.worktreeCount - removedCount),
    scannedWorktreeCount: Math.max(0, analysis.scannedWorktreeCount - scannedDelta),
    unavailableWorktreeCount: Math.max(0, analysis.unavailableWorktreeCount - unavailableDelta),
    totalSizeBytes: Math.max(0, analysis.totalSizeBytes - totalSizeDelta),
    reclaimableBytes: Math.max(0, analysis.reclaimableBytes - reclaimableDelta),
    repos: analysis.repos.map((repo) => {
      const delta = removedByRepo.get(analysisRepoKey(repo))
      return delta
        ? {
            ...repo,
            worktreeCount: Math.max(0, repo.worktreeCount - delta.worktreeCount),
            scannedWorktreeCount: Math.max(
              0,
              repo.scannedWorktreeCount - delta.scannedWorktreeCount
            ),
            unavailableWorktreeCount: Math.max(
              0,
              repo.unavailableWorktreeCount - delta.unavailableWorktreeCount
            ),
            totalSizeBytes: Math.max(0, repo.totalSizeBytes - delta.totalSizeBytes),
            reclaimableBytes: Math.max(0, repo.reclaimableBytes - delta.reclaimableBytes)
          }
        : repo
    })
  }
}
