import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Repo } from '../../../shared/repository/repo-types'
import type { WorkspaceSpaceScanProgress } from '../../../shared/workspace-disk-space/workspace-space-types'
import { getWorktreeExecutionHostId } from '../../../shared/execution-host/execution-host'
import type { RuntimeStore } from '../../runtime/construction/runtime-store-contract'
import { scanWorkspaceSpaceRepo } from './workspace-space-repo-scan'
import { listRepoWorktrees } from '../catalog/repo-worktrees'
import { scanLocalWorkspaceSpaceWorktreeViaWorker } from './workspace-space-scan-worker-client'

vi.mock('../catalog/repo-worktrees', () => ({
  createFolderWorktree: (repo: Repo) => ({
    path: repo.path,
    head: '',
    branch: '',
    isBare: false,
    isMainWorktree: true
  }),
  listRepoWorktrees: vi.fn()
}))

vi.mock('./workspace-space-scan-worker-client', () => ({
  scanLocalWorkspaceSpaceWorktreeViaWorker: vi.fn()
}))

vi.mock('../../utility-worker-host/heavy-worker-spawn', () => ({
  heavyWorkersPauseMessage: () => null
}))

const store = {
  getRepos: () => []
} as unknown as RuntimeStore

function repo(overrides: Partial<Repo> = {}): Repo {
  return {
    id: 'repo',
    path: '/repo/space-scan',
    displayName: 'repo',
    badgeColor: '#000000',
    addedAt: 0,
    ...overrides
  }
}

function progress(): WorkspaceSpaceScanProgress {
  return {
    scanId: '1',
    state: 'running',
    startedAt: 0,
    updatedAt: 0,
    totalRepoCount: 1,
    scannedRepoCount: 0,
    totalWorktreeCount: 0,
    scannedWorktreeCount: 0,
    currentRepoDisplayName: null,
    currentWorktreeDisplayName: null
  }
}

function scan(target: Repo) {
  return scanWorkspaceSpaceRepo({
    repo: target,
    scannedAt: 1,
    store,
    limiters: { localWorktree: (task) => task() },
    progress: progress(),
    options: {},
    readLocalDuDepthOne: async () => ''
  })
}

beforeEach(() => {
  vi.mocked(listRepoWorktrees).mockReset()
  vi.mocked(scanLocalWorkspaceSpaceWorktreeViaWorker).mockReset()
  vi.mocked(listRepoWorktrees).mockResolvedValue([
    { path: '/repo/space-scan', head: 'HEAD', branch: 'main', isBare: false, isMainWorktree: true }
  ])
  vi.mocked(scanLocalWorkspaceSpaceWorktreeViaWorker).mockImplementation(
    async (repo, worktree, scannedAt) => ({
      worktreeId: worktree.id,
      repoId: 'repo',
      executionHostId: getWorktreeExecutionHostId(worktree, repo),
      repoDisplayName: 'repo',
      repoPath: '/repo/space-scan',
      displayName: worktree.displayName ?? '',
      path: worktree.path,
      branch: worktree.branch,
      isMainWorktree: worktree.isMainWorktree,
      isRemote: false,
      isSparse: false,
      canDelete: false,
      lastActivityAt: 0,
      scannedAt,
      status: 'ok',
      error: null,
      sizeBytes: 10,
      reclaimableBytes: 0,
      skippedEntryCount: 0,
      topLevelItems: [],
      omittedTopLevelItemCount: 0,
      omittedTopLevelSizeBytes: 0
    })
  )
})

describe('scanWorkspaceSpaceRepo store-owned runtime stamps', () => {
  it('scans a runtime-stamped store row locally when it has no SSH connection', async () => {
    const target = repo({ executionHostId: 'runtime:env-42', connectionId: null })

    const result = await scan(target)

    expect(listRepoWorktrees).toHaveBeenCalledWith(
      expect.objectContaining({ executionHostId: 'local' }),
      expect.anything()
    )
    expect(result.summary.scannedWorktreeCount).toBe(1)
    expect(result.summary.unavailableWorktreeCount).toBe(0)
    expect(result.worktrees[0]?.status).toBe('ok')
    expect(result.worktrees[0]?.executionHostId).toBe('runtime:env-42')
    expect(result.summary.executionHostId).toBe('runtime:env-42')
  })

  it('keeps a runtime-stamped row with a nested SSH connection unavailable', async () => {
    const target = repo({ executionHostId: 'runtime:env-42', connectionId: 'box-1' })

    const result = await scan(target)

    expect(listRepoWorktrees).not.toHaveBeenCalled()
    expect(scanLocalWorkspaceSpaceWorktreeViaWorker).not.toHaveBeenCalled()
    expect(result.worktrees).toEqual([])
    expect(result.summary.error).not.toBeNull()
    expect(result.summary.unavailableWorktreeCount).toBe(1)
  })

  it('keeps local routing for an explicit local row with a stale connectionId', async () => {
    const target = repo({ executionHostId: 'local', connectionId: 'box-1' })

    const result = await scan(target)

    expect(listRepoWorktrees).toHaveBeenCalledWith(
      expect.objectContaining({ executionHostId: 'local' }),
      expect.anything()
    )
    expect(scanLocalWorkspaceSpaceWorktreeViaWorker).toHaveBeenCalledTimes(1)
    expect(result.summary.isRemote).toBe(false)
    expect(result.summary.scannedWorktreeCount).toBe(1)
  })
})
