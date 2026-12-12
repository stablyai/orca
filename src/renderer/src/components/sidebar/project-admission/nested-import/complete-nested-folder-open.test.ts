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

import {
  completeNestedFolderOpen,
  resolveNestedFolderDisplayName
} from './complete-nested-folder-open'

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
  it('forwards displayName to addRepoPath on the git_repo branch and omits it when unedited', async () => {
    const repo = makeRepo('git')
    addRepoPath.mockResolvedValue(repo)
    const fetchWorktrees = vi.fn().mockResolvedValue(undefined)
    const onGitRepoReady = vi.fn().mockResolvedValue(undefined)

    const editedDisplayName = resolveNestedFolderDisplayName('Acme Workspace', '/workspace/root')
    expect(editedDisplayName).toBe('Acme Workspace')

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
      displayName: editedDisplayName,
      closeModal: vi.fn(),
      fetchWorktrees,
      onGitRepoReady,
      takeProjectReporter: () => null,
      setIsAdding: vi.fn()
    })

    expect(addRepoPath).toHaveBeenCalledWith('/workspace/root', 'git', {
      runtimeEnvironmentId: null,
      displayName: 'Acme Workspace'
    })

    addRepoPath.mockClear()
    const defaultDisplayName = resolveNestedFolderDisplayName('root', '/workspace/root')
    expect(defaultDisplayName).toBeUndefined()

    await completeNestedFolderOpen({
      scan: makeScan('git_repo'),
      generation: 2,
      currentGeneration: () => 2,
      attemptId: 'attempt-2',
      runtimeKind: 'local',
      connectionId: null,
      selectedCount: 1,
      getRuntimeKind: () => 'local',
      owner: null,
      activeRuntimeEnvironmentId: null,
      ...(defaultDisplayName ? { displayName: defaultDisplayName } : {}),
      closeModal: vi.fn(),
      fetchWorktrees,
      onGitRepoReady,
      takeProjectReporter: () => null,
      setIsAdding: vi.fn()
    })

    expect(addRepoPath).toHaveBeenCalledWith('/workspace/root', 'git', {
      runtimeEnvironmentId: null
    })
  })
})
