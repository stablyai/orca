import { describe, expect, it, vi } from 'vitest'
import type { RuntimeStore } from '../../runtime/construction/runtime-store-contract'
import type { Repo } from '../../../shared/repository/repo-types'
import type { WorkspaceSpaceScanProgress } from '../../../shared/workspace-disk-space/workspace-space-types'
import { scanWorkspaceSpaceRepo } from './workspace-space-repo-scan'

describe('scanWorkspaceSpaceRepo', () => {
  it('skips worktree listing and disk scanning for folder-only projects', async () => {
    const repo: Repo = {
      id: 'folder-project',
      path: '/projects/notes',
      displayName: 'Notes',
      badgeColor: '#000000',
      addedAt: 0,
      kind: 'folder'
    }
    const progress: WorkspaceSpaceScanProgress = {
      scanId: 'scan-1',
      state: 'running',
      startedAt: 1,
      updatedAt: 1,
      totalRepoCount: 1,
      scannedRepoCount: 0,
      totalWorktreeCount: 0,
      scannedWorktreeCount: 0,
      currentRepoDisplayName: null,
      currentWorktreeDisplayName: null
    }
    const localWorktree = vi.fn(async <T>(task: () => Promise<T>) => task())
    const readLocalDuDepthOne = vi.fn(async () => '')

    const result = await scanWorkspaceSpaceRepo({
      repo,
      scannedAt: 2,
      store: {} as RuntimeStore,
      limiters: { localWorktree },
      progress,
      options: {},
      readLocalDuDepthOne
    })

    expect(result.worktrees).toEqual([])
    expect(result.summary).toMatchObject({
      repoId: 'folder-project',
      displayName: 'Notes',
      path: '/projects/notes',
      isRemote: false,
      worktreeCount: 0,
      scannedWorktreeCount: 0,
      unavailableWorktreeCount: 0,
      totalSizeBytes: 0,
      reclaimableBytes: 0,
      error: null
    })
    expect(localWorktree).not.toHaveBeenCalled()
    expect(readLocalDuDepthOne).not.toHaveBeenCalled()
    expect(progress.scannedRepoCount).toBe(1)
  })
})
