import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { NestedRepoScanResult } from '../../../../../../shared/project/groups/project-group-types'
import type { Repo } from '../../../../../../shared/repository/repo-types'

const addRepoPath = vi.fn()
const addNonGitFolder = vi.fn()
const openModal = vi.fn()

vi.mock('@/store/index', () => ({
  useAppStore: {
    getState: () => ({
      addRepoPath,
      addNonGitFolder,
      openModal
    })
  }
}))

vi.mock('@/diagnostics/telemetry/telemetry', () => ({
  track: vi.fn()
}))

vi.mock('sonner', () => ({
  toast: { error: vi.fn() }
}))

import { completeNestedFolderOpen } from './complete-nested-folder-open'

function makeScan(
  selectedPathKind: NestedRepoScanResult['selectedPathKind']
): NestedRepoScanResult {
  return {
    selectedPath: '/workspace/root',
    selectedPathKind,
    repos: [{ path: '/workspace/root/tools', displayName: 'tools', depth: 1 }],
    truncated: false,
    timedOut: false,
    stopped: false,
    durationMs: 5,
    maxDepth: 3,
    maxRepos: 100,
    timeoutMs: 15_000
  }
}

function makeRepo(kind: 'git' | 'folder'): Repo {
  return {
    id: `repo-${kind}`,
    path: '/workspace/root',
    displayName: 'root',
    badgeColor: '#000000',
    addedAt: 1,
    kind
  }
}

beforeEach(() => {
  vi.clearAllMocks()
})

describe('completeNestedFolderOpen', () => {
  it('adds a git_repo root via addRepoPath, refreshes worktrees, and completes via onGitRepoReady', async () => {
    const repo = makeRepo('git')
    addRepoPath.mockResolvedValue(repo)
    const fetchWorktrees = vi.fn().mockResolvedValue(undefined)
    const onGitRepoReady = vi.fn().mockResolvedValue(undefined)
    const reporter = vi.fn()
    const closeModal = vi.fn()
    const reportProject = vi.fn()
    const setIsAdding = vi.fn()

    await completeNestedFolderOpen({
      scan: makeScan('git_repo'),
      generation: 1,
      currentGeneration: () => 1,
      attemptId: 'attempt-1',
      runtimeKind: 'local',
      connectionId: null,
      selectedCount: 1,
      getRuntimeKind: () => 'local',
      owner: null,
      activeRuntimeEnvironmentId: null,
      closeModal,
      fetchWorktrees,
      onGitRepoReady,
      takeProjectReporter: () => reporter,
      reportProject,
      setIsAdding
    })

    expect(addRepoPath).toHaveBeenCalledWith('/workspace/root', 'git', {
      runtimeEnvironmentId: null
    })
    expect(addNonGitFolder).not.toHaveBeenCalled()
    expect(fetchWorktrees).toHaveBeenCalledWith('repo-git', {
      requireAuthoritative: true,
      executionHostId: 'local'
    })
    expect(onGitRepoReady).toHaveBeenCalledWith('repo-git', 'local_folder_picker', 'local')
    expect(reporter).toHaveBeenCalledWith({ repo })
    expect(reportProject).not.toHaveBeenCalled()
    expect(setIsAdding).toHaveBeenNthCalledWith(1, true)
    expect(setIsAdding).toHaveBeenLastCalledWith(false)
  })

  it('preserves addNonGitFolder path for non_git_folder scans', async () => {
    const repo = makeRepo('folder')
    addNonGitFolder.mockResolvedValue(repo)
    const fetchWorktrees = vi.fn()
    const onGitRepoReady = vi.fn()
    const closeModal = vi.fn()
    const reportProject = vi.fn()

    await completeNestedFolderOpen({
      scan: makeScan('non_git_folder'),
      generation: 1,
      currentGeneration: () => 1,
      attemptId: 'attempt-2',
      runtimeKind: 'local',
      connectionId: null,
      selectedCount: 0,
      getRuntimeKind: () => 'local',
      owner: null,
      activeRuntimeEnvironmentId: null,
      closeModal,
      fetchWorktrees,
      onGitRepoReady,
      takeProjectReporter: () => null,
      reportProject,
      setIsAdding: vi.fn()
    })

    expect(addNonGitFolder).toHaveBeenCalledWith('/workspace/root', {
      runtimeEnvironmentId: null
    })
    expect(addRepoPath).not.toHaveBeenCalled()
    expect(fetchWorktrees).not.toHaveBeenCalled()
    expect(onGitRepoReady).not.toHaveBeenCalled()
    expect(reportProject).toHaveBeenCalledWith(repo)
    expect(closeModal).toHaveBeenCalledTimes(1)
  })
})
