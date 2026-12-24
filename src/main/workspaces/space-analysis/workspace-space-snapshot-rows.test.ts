import { expect, it } from 'vitest'
import { compactWorkspaceSpaceItems } from '../../../shared/workspace-disk-space/workspace-space-compaction'
import type {
  WorkspaceSpaceAnalysis,
  WorkspaceSpaceItem
} from '../../../shared/workspace-disk-space/workspace-space-types'
import { stripTopLevelItems } from './workspace-space-snapshot-rows'

it('counts compacted top-level entries and their bytes exactly once in saved scans', () => {
  const items = Array.from({ length: 49 }, (_, index): WorkspaceSpaceItem => ({
    name: `entry-${index}`,
    path: `/workspace/entry-${index}`,
    kind: 'file',
    sizeBytes: 1024
  }))
  const sizeBytes = items.length * 1024
  const analysis: WorkspaceSpaceAnalysis = {
    scannedAt: 1,
    totalSizeBytes: sizeBytes,
    reclaimableBytes: 0,
    worktreeCount: 1,
    scannedWorktreeCount: 1,
    unavailableWorktreeCount: 0,
    repos: [],
    worktrees: [
      {
        worktreeId: 'workspace',
        repoId: 'repo',
        repoDisplayName: 'Repo',
        repoPath: '/workspace',
        displayName: 'Workspace',
        path: '/workspace',
        branch: 'main',
        isMainWorktree: true,
        isRemote: false,
        isSparse: false,
        canDelete: false,
        lastActivityAt: 1,
        status: 'ok',
        error: null,
        scannedAt: 1,
        sizeBytes,
        reclaimableBytes: 0,
        skippedEntryCount: 0,
        ...compactWorkspaceSpaceItems(items)
      }
    ]
  }

  expect(stripTopLevelItems(analysis).worktrees[0]).toMatchObject({
    omittedTopLevelItemCount: 49,
    omittedTopLevelSizeBytes: 50176
  })
})
