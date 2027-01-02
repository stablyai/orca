import type { WorkspaceSpaceWorktree } from '#shared/workspace-disk-space/workspace-space-types'

export type WorkspaceSpaceFilteredSummary = {
  isFiltered: boolean
  matchingCount: number
  measuredCount: number
  measuredBytes: number
}

export function getWorkspaceSpaceFilteredSummary(
  rows: readonly Pick<WorkspaceSpaceWorktree, 'status' | 'sizeBytes'>[],
  query: string,
  onlyDeletable: boolean
): WorkspaceSpaceFilteredSummary {
  const isFiltered = query.trim().length > 0 || onlyDeletable
  let measuredCount = 0
  let measuredBytes = 0

  for (const row of rows) {
    if (row.status === 'ok') {
      measuredCount += 1
      measuredBytes += row.sizeBytes
    }
  }

  return {
    isFiltered,
    matchingCount: rows.length,
    measuredCount,
    measuredBytes
  }
}
