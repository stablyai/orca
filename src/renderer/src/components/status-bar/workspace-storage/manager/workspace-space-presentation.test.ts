import { describe, expect, it } from 'vitest'
import type { WorkspaceSpaceWorktree } from '../../../../../../shared/workspace-disk-space/workspace-space-types'
import { filterWorkspaceSpaceRows } from './workspace-space-presentation'

function row(displayName: string): WorkspaceSpaceWorktree {
  return {
    worktreeId: displayName,
    repoId: 'repo',
    repoDisplayName: 'repo',
    repoPath: '/repo',
    displayName,
    path: `/repo/${displayName}`,
    branch: 'main',
    isMainWorktree: false,
    isRemote: false,
    isSparse: false,
    canDelete: true,
    lastActivityAt: 0,
    status: 'ok',
    error: null,
    scannedAt: 0,
    sizeBytes: 0,
    reclaimableBytes: 0,
    skippedEntryCount: 0,
    topLevelItems: [],
    omittedTopLevelItemCount: 0,
    omittedTopLevelSizeBytes: 0
  }
}

describe('filterWorkspaceSpaceRows', () => {
  it('matches composed queries against macOS-decomposed names and keeps plain hits', () => {
    const rows = [row('한글'.normalize('NFD')), row('Café'.normalize('NFD'))]
    const match = (query: string): string[] =>
      filterWorkspaceSpaceRows(rows, query, false).map((entry) => entry.displayName)

    expect(match('한글')).toEqual([rows[0].displayName])
    expect(match('café')).toEqual([rows[1].displayName])
    expect(match('cafe')).toEqual([rows[1].displayName])
  })
})
