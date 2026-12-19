import { describe, expect, it, vi } from 'vitest'
import type { GitLabWorkItem } from '../../../../../shared/gitlab/gitlab-types'
import type { Repo } from '../../../../../shared/repository/repo-types'
import type { GitLabMrStartPoint } from '../../../../../shared/worktree/types'
import { resolveComposerBranchNameOverrideForCreate } from '../../../../../shared/new-workspace/composer-branch-selection'
import { getWorkspaceSeedName } from '@/lib/workspace/creation/new-workspace'
import {
  getInitialGitLabMrStartPointSelection,
  retargetReviewStartPointSelection
} from '../composer-decisions'
import { resolvePendingGitLabMrStartPoint } from './gitlab-mr-submit-resolution'

const repo: Repo = {
  id: 'repo-1',
  path: '/tmp/repo-1',
  displayName: 'repo-1',
  badgeColor: '#000000',
  addedAt: 0
}

const mrItem: GitLabWorkItem = {
  id: 'mr-42',
  repoId: repo.id,
  projectRef: { host: 'gitlab.example', path: 'team/app' },
  type: 'mr',
  number: 42,
  title: 'Preserve MR branch',
  state: 'opened',
  author: 'alice',
  labels: [],
  branchName: 'TASK-123',
  baseRefName: 'main',
  isCrossRepository: false,
  url: 'https://gitlab.example/team/app/-/merge_requests/42',
  updatedAt: '2026-11-01T00:00:00.000Z'
}

const linkedWorkItem = {
  provider: 'gitlab' as const,
  type: 'mr' as const,
  number: 42,
  title: mrItem.title,
  url: mrItem.url,
  repoId: repo.id
}

function createSetters() {
  return {
    setBaseBranch: vi.fn(),
    setBaseBranchNamesWorkspace: vi.fn(),
    setCompareBaseRef: vi.fn(),
    setPushTarget: vi.fn(),
    setBranchNameOverride: vi.fn(),
    setBranchNameOverridePreservesNameEdits: vi.fn(),
    setForkPushWarning: vi.fn()
  }
}

describe('GitLab MR submit resolution', () => {
  it('seeds and retargets initial GitLab MR selections while dropping cached resolution', () => {
    const selection = getInitialGitLabMrStartPointSelection({
      item: mrItem,
      linkedWorkItem,
      repoId: repo.id
    })
    expect(selection).toEqual({ kind: 'gitlab-mr', repoId: repo.id, item: mrItem })

    const withResolved = {
      ...selection!,
      resolved: { baseBranch: 'origin/TASK-123', branchNameOverride: 'TASK-123' }
    }
    expect(retargetReviewStartPointSelection(withResolved, 'repo-2')).toEqual({
      kind: 'gitlab-mr',
      repoId: 'repo-2',
      item: mrItem
    })
    expect(
      getInitialGitLabMrStartPointSelection({
        item: { ...mrItem, type: 'issue' },
        linkedWorkItem: { ...linkedWorkItem, type: 'issue' },
        repoId: repo.id
      })
    ).toBeNull()
  })

  it('resolves, caches, and applies MR start points with branchNameOverride fallback', async () => {
    const resolveMrBase = vi.fn().mockResolvedValue({
      baseBranch: 'origin/TASK-123',
      compareBaseRef: 'refs/remotes/origin/main',
      pushTarget: { remoteName: 'origin', branchName: 'TASK-123' }
    } satisfies GitLabMrStartPoint)
    const originalWindow = globalThis.window
    vi.stubGlobal('window', { api: { worktrees: { resolveMrBase } } })
    try {
      const startPointSelection = getInitialGitLabMrStartPointSelection({
        item: mrItem,
        linkedWorkItem,
        repoId: repo.id
      })!
      const setters = createSetters()

      const first = await resolvePendingGitLabMrStartPoint({
        isProjectGroupTarget: false,
        linkedWorkItem,
        selectedRepo: repo,
        selectedRepoIsGit: true,
        startPointSelection,
        getCurrentBranchNameOverride: () => undefined,
        isCurrentSelection: () => true,
        setters
      })
      const second = await resolvePendingGitLabMrStartPoint({
        isProjectGroupTarget: false,
        linkedWorkItem,
        selectedRepo: repo,
        selectedRepoIsGit: true,
        startPointSelection,
        getCurrentBranchNameOverride: () => undefined,
        isCurrentSelection: () => true,
        setters
      })

      expect(resolveMrBase).toHaveBeenCalledTimes(1)
      expect(resolveMrBase).toHaveBeenCalledWith({
        repoId: repo.id,
        wakeWslDistro: true,
        mrIid: 42,
        sourceBranch: 'TASK-123',
        targetBranch: 'main',
        isCrossRepository: false,
        expectedProjectRef: mrItem.projectRef
      })
      expect(first).toEqual({
        kind: 'gitlab-mr-start-point',
        baseBranch: 'origin/TASK-123',
        compareBaseRef: 'refs/remotes/origin/main',
        pushTarget: { remoteName: 'origin', branchName: 'TASK-123' },
        branchNameOverride: 'TASK-123'
      })
      expect(second).toEqual(first)
      expect(setters.setBranchNameOverride).toHaveBeenCalledWith('TASK-123')
      expect(setters.setBranchNameOverridePreservesNameEdits).toHaveBeenCalledWith(true)
    } finally {
      vi.stubGlobal('window', originalWindow)
    }
  })

  it('preserves a manual branch override and clears the mismatched pushTarget', async () => {
    const startPointSelection = {
      kind: 'gitlab-mr' as const,
      repoId: repo.id,
      item: mrItem,
      resolved: {
        baseBranch: 'origin/TASK-123',
        compareBaseRef: 'refs/remotes/origin/main',
        pushTarget: { remoteName: 'origin', branchName: 'TASK-123' },
        branchNameOverride: 'TASK-123'
      }
    }
    const setters = createSetters()

    const resolution = await resolvePendingGitLabMrStartPoint({
      isProjectGroupTarget: false,
      linkedWorkItem,
      selectedRepo: repo,
      selectedRepoIsGit: true,
      startPointSelection,
      getCurrentBranchNameOverride: () => 'custom-branch',
      isCurrentSelection: () => true,
      setters
    })

    expect(resolution).toEqual({
      kind: 'gitlab-mr-start-point',
      baseBranch: 'origin/TASK-123',
      compareBaseRef: 'refs/remotes/origin/main',
      branchNameOverride: 'custom-branch'
    })
    expect(setters.setPushTarget).toHaveBeenCalledWith(undefined)
    expect(setters.setBranchNameOverride).toHaveBeenCalledWith('custom-branch')
    expect(
      resolveComposerBranchNameOverrideForCreate({
        branchNameOverride: 'TASK-123',
        branchAutoName: '',
        workspaceName: 'mr-42',
        preserveWorkspaceNameEdits: true
      })
    ).toBe('TASK-123')
  })

  it('preserves an explicit branch clear and manual edits marked branchOverrideEdited', async () => {
    const resolved = {
      baseBranch: 'origin/TASK-123',
      compareBaseRef: 'refs/remotes/origin/main',
      pushTarget: { remoteName: 'origin', branchName: 'TASK-123' },
      branchNameOverride: 'TASK-123'
    }

    const clearedSetters = createSetters()
    const clearedResolution = await resolvePendingGitLabMrStartPoint({
      isProjectGroupTarget: false,
      linkedWorkItem,
      selectedRepo: repo,
      selectedRepoIsGit: true,
      startPointSelection: {
        kind: 'gitlab-mr',
        repoId: repo.id,
        item: mrItem,
        resolved,
        branchOverrideEdited: true
      },
      getCurrentBranchNameOverride: () => undefined,
      isCurrentSelection: () => true,
      setters: clearedSetters
    })
    expect(clearedResolution).toEqual({
      kind: 'gitlab-mr-start-point',
      baseBranch: 'origin/TASK-123',
      compareBaseRef: 'refs/remotes/origin/main'
    })
    expect(clearedSetters.setBranchNameOverride).toHaveBeenCalledWith(undefined)
    expect(clearedSetters.setPushTarget).toHaveBeenCalledWith(undefined)

    const untouchedSetters = createSetters()
    const untouchedResolution = await resolvePendingGitLabMrStartPoint({
      isProjectGroupTarget: false,
      linkedWorkItem,
      selectedRepo: repo,
      selectedRepoIsGit: true,
      startPointSelection: {
        kind: 'gitlab-mr',
        repoId: repo.id,
        item: mrItem,
        resolved
      },
      getCurrentBranchNameOverride: () => undefined,
      isCurrentSelection: () => true,
      setters: untouchedSetters
    })
    expect(untouchedResolution).toEqual({
      kind: 'gitlab-mr-start-point',
      baseBranch: 'origin/TASK-123',
      compareBaseRef: 'refs/remotes/origin/main',
      pushTarget: { remoteName: 'origin', branchName: 'TASK-123' },
      branchNameOverride: 'TASK-123'
    })

    const editedSetters = createSetters()
    const editedResolution = await resolvePendingGitLabMrStartPoint({
      isProjectGroupTarget: false,
      linkedWorkItem,
      selectedRepo: repo,
      selectedRepoIsGit: true,
      startPointSelection: {
        kind: 'gitlab-mr',
        repoId: repo.id,
        item: mrItem,
        resolved,
        branchOverrideEdited: true
      },
      getCurrentBranchNameOverride: () => 'custom-branch',
      isCurrentSelection: () => true,
      setters: editedSetters
    })
    expect(editedResolution).toEqual({
      kind: 'gitlab-mr-start-point',
      baseBranch: 'origin/TASK-123',
      compareBaseRef: 'refs/remotes/origin/main',
      branchNameOverride: 'custom-branch'
    })
    expect(editedSetters.setPushTarget).toHaveBeenCalledWith(undefined)
    expect(editedSetters.setBranchNameOverride).toHaveBeenCalledWith('custom-branch')

    const matchingEditSetters = createSetters()
    const matchingEditResolution = await resolvePendingGitLabMrStartPoint({
      isProjectGroupTarget: false,
      linkedWorkItem,
      selectedRepo: repo,
      selectedRepoIsGit: true,
      startPointSelection: {
        kind: 'gitlab-mr',
        repoId: repo.id,
        item: mrItem,
        resolved,
        branchOverrideEdited: true
      },
      getCurrentBranchNameOverride: () => 'TASK-123 ',
      isCurrentSelection: () => true,
      setters: matchingEditSetters
    })
    expect(matchingEditResolution).toEqual({
      kind: 'gitlab-mr-start-point',
      baseBranch: 'origin/TASK-123',
      compareBaseRef: 'refs/remotes/origin/main',
      pushTarget: { remoteName: 'origin', branchName: 'TASK-123' },
      branchNameOverride: 'TASK-123'
    })
    expect(matchingEditSetters.setPushTarget).toHaveBeenCalledWith({
      remoteName: 'origin',
      branchName: 'TASK-123'
    })
  })

  it('reads a branch edit made while MR base resolution is in flight', async () => {
    let releaseResolve!: (value: GitLabMrStartPoint) => void
    const resolveMrBase = vi.fn().mockImplementation(
      () =>
        new Promise<GitLabMrStartPoint>((resolve) => {
          releaseResolve = resolve
        })
    )
    const originalWindow = globalThis.window
    vi.stubGlobal('window', { api: { worktrees: { resolveMrBase } } })
    try {
      const startPointSelection = getInitialGitLabMrStartPointSelection({
        item: mrItem,
        linkedWorkItem,
        repoId: repo.id
      })!
      let liveOverride: string | undefined
      const setters = createSetters()
      const pending = resolvePendingGitLabMrStartPoint({
        isProjectGroupTarget: false,
        linkedWorkItem,
        selectedRepo: repo,
        selectedRepoIsGit: true,
        startPointSelection,
        getCurrentBranchNameOverride: () => liveOverride,
        isCurrentSelection: () => true,
        setters
      })
      // Simulate a user typing while the RPC is still pending.
      liveOverride = 'in-flight-branch'
      startPointSelection.branchOverrideEdited = true
      startPointSelection.editedBranchNameOverride = 'in-flight-branch'
      releaseResolve({
        baseBranch: 'origin/TASK-123',
        compareBaseRef: 'refs/remotes/origin/main',
        pushTarget: { remoteName: 'origin', branchName: 'TASK-123' },
        branchNameOverride: 'TASK-123'
      })
      const resolution = await pending
      expect(resolution).toEqual({
        kind: 'gitlab-mr-start-point',
        baseBranch: 'origin/TASK-123',
        compareBaseRef: 'refs/remotes/origin/main',
        branchNameOverride: 'in-flight-branch'
      })
      expect(setters.setBranchNameOverride).toHaveBeenCalledWith('in-flight-branch')
      expect(setters.setPushTarget).toHaveBeenCalledWith(undefined)
    } finally {
      vi.stubGlobal('window', originalWindow)
    }
  })

  it('seeds blank GitLab MR workspace names as mr-<iid>', () => {
    expect(
      getWorkspaceSeedName({
        explicitName: '',
        prompt: '',
        linkedIssueNumber: null,
        linkedPR: null,
        linkedGitLabMR: 42,
        fallbackName: 'sea-otter'
      })
    ).toBe('mr-42')
  })
})
