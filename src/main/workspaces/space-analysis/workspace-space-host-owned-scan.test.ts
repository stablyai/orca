import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Repo } from '../../../shared/repository/repo-types'
import { getWorktreeExecutionHostId } from '../../../shared/execution-host/execution-host'
import type { RuntimeStore } from '../../runtime/construction/runtime-store-contract'
import { analyzeWorkspaceSpace } from './workspace-space-analysis'
import {
  persistWorkspaceSpaceAnalysisSnapshot,
  readHostOwnedWorkspaceSpaceAnalysisSnapshot
} from './workspace-space-analysis-snapshot'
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

vi.mock('../../worker-thread-child-process/worker-thread-child-process', async () => {
  const { EventEmitter } = await import('node:events')
  return {
    spawnProcessOnWorkerThread: () => {
      const child = Object.assign(new EventEmitter(), {
        stdout: new EventEmitter(),
        kill: () => {}
      })
      setImmediate(() => child.emit('close', 0))
      return child
    }
  }
})

const fixtures: string[] = []
let repos: Repo[] = []
const store = {
  getRepos: () => repos,
  getAllWorktreeMeta: () => ({}),
  getWorktreeMeta: () => undefined
} as unknown as RuntimeStore

function repo(overrides: Partial<Repo> = {}): Repo {
  return {
    id: 'repo',
    path: '/repo/default',
    displayName: 'repo',
    badgeColor: '#000000',
    addedAt: 0,
    ...overrides
  }
}

beforeEach(() => {
  repos = []
  vi.mocked(listRepoWorktrees).mockReset()
  vi.mocked(scanLocalWorkspaceSpaceWorktreeViaWorker).mockReset()
  vi.mocked(listRepoWorktrees).mockImplementation(async (target) => [
    {
      path: target.path,
      head: 'HEAD',
      branch: 'main',
      isBare: false,
      isMainWorktree: true
    }
  ])
  vi.mocked(scanLocalWorkspaceSpaceWorktreeViaWorker).mockImplementation(
    async (targetRepo, worktree, scannedAt) => ({
      worktreeId: worktree.id,
      repoId: targetRepo.id,
      executionHostId: getWorktreeExecutionHostId(worktree, targetRepo),
      repoDisplayName: targetRepo.displayName,
      repoPath: targetRepo.path,
      displayName: worktree.displayName ?? '',
      path: worktree.path,
      branch: worktree.branch,
      isMainWorktree: worktree.isMainWorktree,
      isRemote: Boolean(targetRepo.connectionId),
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

afterEach(async () => {
  await Promise.all(fixtures.splice(0).map((path) => rm(path, { recursive: true, force: true })))
})

describe('host-owned workspace space analysis', () => {
  it('scans a runtime-stamped no-SSH row locally and skips nested SSH rows', async () => {
    repos = [
      repo({
        id: 'repo-runtime',
        path: '/repo/runtime',
        displayName: 'runtime',
        executionHostId: 'runtime:env-42',
        connectionId: null
      }),
      repo({
        id: 'repo-nested',
        path: '/repo/nested',
        displayName: 'nested',
        executionHostId: 'runtime:env-9',
        connectionId: 'box-1'
      }),
      repo({
        id: 'repo-ssh',
        path: '/repo/ssh',
        displayName: 'ssh',
        executionHostId: 'ssh:box-2'
      }),
      repo({
        id: 'repo-legacy',
        path: '/repo/legacy',
        displayName: 'legacy',
        connectionId: 'box-legacy'
      }),
      repo({
        id: 'repo-local-ssh',
        path: '/repo/local-ssh',
        displayName: 'local-ssh',
        executionHostId: 'local',
        connectionId: 'box-stale'
      })
    ]
    const progress: { totalRepoCount: number; scannedRepoCount: number }[] = []

    const analysis = await analyzeWorkspaceSpace(store, {
      hostOwnedOnly: true,
      onProgress: (update) => {
        progress.push({
          totalRepoCount: update.totalRepoCount,
          scannedRepoCount: update.scannedRepoCount
        })
      }
    })

    expect(listRepoWorktrees).toHaveBeenCalledTimes(1)
    expect(listRepoWorktrees).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 'repo-runtime',
        executionHostId: 'local',
        connectionId: null
      }),
      expect.anything()
    )
    expect(scanLocalWorkspaceSpaceWorktreeViaWorker).toHaveBeenCalledTimes(1)
    expect(analysis.repos.map((item) => item.repoId)).toEqual(['repo-runtime'])
    expect(analysis.repos[0]).toEqual(
      expect.objectContaining({
        executionHostId: 'runtime:env-42',
        isRemote: false,
        scannedWorktreeCount: 1
      })
    )
    expect(analysis.worktrees).toHaveLength(1)
    expect(analysis.worktrees[0]).toEqual(
      expect.objectContaining({
        repoId: 'repo-runtime',
        executionHostId: 'runtime:env-42',
        isRemote: false,
        status: 'ok',
        sizeBytes: 10
      })
    )
    expect(analysis.totalSizeBytes).toBe(10)
    expect(progress.at(-1)).toEqual({ totalRepoCount: 1, scannedRepoCount: 1 })
  })

  it('retains locally measured runtime rows in host-owned snapshots and filters remote rows out', async () => {
    repos = [
      repo({
        id: 'repo-runtime',
        path: '/repo/runtime',
        displayName: 'runtime',
        executionHostId: 'runtime:env-42',
        connectionId: null
      })
    ]
    const analysis = await analyzeWorkspaceSpace(store, { hostOwnedOnly: true })
    const runtimeRepo = analysis.repos[0]
    const runtimeWorktree = analysis.worktrees[0]
    if (!runtimeRepo || !runtimeWorktree) {
      throw new Error('Expected runtime-stamped scan result')
    }
    const remoteRepo = {
      ...runtimeRepo,
      repoId: 'repo-remote',
      executionHostId: 'ssh:box-2' as const,
      isRemote: true
    }
    const remoteWorktree = {
      ...runtimeWorktree,
      worktreeId: 'repo-remote::/repo/remote',
      repoId: 'repo-remote',
      executionHostId: 'ssh:box-2' as const,
      isRemote: true
    }
    const mixed = {
      ...analysis,
      scannedAt: analysis.scannedAt + 1,
      worktreeCount: 2,
      repos: [...analysis.repos, remoteRepo],
      worktrees: [...analysis.worktrees, remoteWorktree]
    }
    const hostDir = await mkdtemp(join(tmpdir(), 'orca-space-host-'))
    const fullDir = await mkdtemp(join(tmpdir(), 'orca-space-full-'))
    fixtures.push(hostDir, fullDir)

    await persistWorkspaceSpaceAnalysisSnapshot(hostDir, analysis, { hostOwnedOnly: true })
    await persistWorkspaceSpaceAnalysisSnapshot(fullDir, mixed)
    const hostSnapshot = await readHostOwnedWorkspaceSpaceAnalysisSnapshot(hostDir)
    const filteredFull = await readHostOwnedWorkspaceSpaceAnalysisSnapshot(fullDir)

    expect(hostSnapshot?.repos.map((item) => item.repoId)).toEqual(['repo-runtime'])
    expect(hostSnapshot?.worktrees).toEqual([
      expect.objectContaining({
        repoId: 'repo-runtime',
        executionHostId: 'runtime:env-42',
        isRemote: false,
        status: 'ok'
      })
    ])
    expect(filteredFull?.repos.map((item) => item.repoId)).toEqual(['repo-runtime'])
    expect(filteredFull?.worktrees).toEqual([
      expect.objectContaining({
        repoId: 'repo-runtime',
        executionHostId: 'runtime:env-42',
        isRemote: false,
        status: 'ok'
      })
    ])
  })
})
