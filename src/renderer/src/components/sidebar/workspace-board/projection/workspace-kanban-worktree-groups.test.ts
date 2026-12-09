import { describe, expect, it } from 'vitest'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import { cloneDefaultWorkspaceStatuses } from '../../../../../../shared/workspace/status/workspace-statuses'
import { getWorktreeHostIdentity } from '../../../../../../shared/worktree/host-qualified-identity'
import type { Worktree } from '../../../../../../shared/worktree/types'
import { groupWorkspaceKanbanWorktrees } from './workspace-kanban-worktree-groups'

function makeWorktree(overrides: Partial<Worktree> & Pick<Worktree, 'id' | 'repoId'>): Worktree {
  return {
    path: `/repos/${overrides.id}`,
    head: '0123456789abcdef0123456789abcdef01234567',
    branch: 'refs/heads/main',
    isBare: false,
    isMainWorktree: false,
    displayName: overrides.id,
    comment: '',
    linkedIssue: null,
    linkedPR: null,
    linkedLinearIssue: null,
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: 100,
    ...overrides
  }
}

describe('groupWorkspaceKanbanWorktrees', () => {
  const workspaceStatuses = cloneDefaultWorkspaceStatuses()
  const repoMap = new Map<string, Pick<Repo, 'kind'>>([
    ['git-repo', { kind: 'git' }],
    ['folder-repo', { kind: 'folder' }]
  ])

  it('excludes git repo primary worktrees across columns while keeping task worktrees, folder workspaces, and provisioned VM roots', () => {
    const worktrees: Worktree[] = [
      makeWorktree({
        id: 'git-repo::/repos/app',
        repoId: 'git-repo',
        isMainWorktree: true,
        branch: 'refs/heads/main',
        workspaceStatus: 'in-progress'
      }),
      makeWorktree({
        id: 'git-repo::/repos/app-detached',
        repoId: 'git-repo',
        isMainWorktree: true,
        branch: '',
        workspaceStatus: 'todo'
      }),
      makeWorktree({
        id: 'git-repo::/repos/app-unborn',
        repoId: 'git-repo',
        isMainWorktree: true,
        branch: '',
        head: '',
        workspaceStatus: 'completed'
      }),
      makeWorktree({
        id: 'git-repo::/repos/app-task',
        repoId: 'git-repo',
        isMainWorktree: false,
        branch: 'refs/heads/feat/task-1',
        workspaceStatus: 'in-progress'
      }),
      makeWorktree({
        id: 'git-repo::/repos/app-provisioned',
        repoId: 'git-repo',
        isMainWorktree: true,
        ephemeralVmCheckoutMode: 'provisioned-root',
        branch: 'refs/heads/feat/vm-task',
        workspaceStatus: 'in-review'
      }),
      makeWorktree({
        id: 'folder:notes',
        repoId: 'folder-repo',
        isMainWorktree: false,
        branch: '',
        head: '',
        workspaceStatus: 'todo'
      }),
      makeWorktree({
        id: 'folder-repo::/repos/folder-project',
        repoId: 'folder-repo',
        isMainWorktree: true,
        branch: '',
        head: '',
        workspaceStatus: 'todo'
      })
    ]
    const visibleWorktreeIds = new Set(worktrees.map(getWorktreeHostIdentity))

    const hidden = groupWorkspaceKanbanWorktrees({
      worktrees,
      visibleWorktreeIds,
      workspaceStatuses,
      sortBy: 'recent',
      hideMainWorktrees: true,
      repoMap
    })

    expect(hidden.get('todo')?.map((w) => w.id)).toEqual([
      'folder-repo::/repos/folder-project',
      'folder:notes'
    ])
    expect(hidden.get('in-progress')?.map((w) => w.id)).toEqual(['git-repo::/repos/app-task'])
    expect(hidden.get('in-review')?.map((w) => w.id)).toEqual(['git-repo::/repos/app-provisioned'])
    expect(hidden.get('completed')?.map((w) => w.id)).toEqual([])
  })

  it('re-includes primary worktrees in their original status columns when toggled back off without mutating workspaceStatus', () => {
    const primary = makeWorktree({
      id: 'git-repo::/repos/app',
      repoId: 'git-repo',
      isMainWorktree: true,
      branch: 'refs/heads/main',
      workspaceStatus: 'in-review'
    })
    const task = makeWorktree({
      id: 'git-repo::/repos/app-task',
      repoId: 'git-repo',
      isMainWorktree: false,
      branch: 'refs/heads/feat/task-1',
      workspaceStatus: 'in-progress'
    })
    const worktrees = [primary, task]
    const visibleWorktreeIds = new Set(worktrees.map(getWorktreeHostIdentity))

    const hidden = groupWorkspaceKanbanWorktrees({
      worktrees,
      visibleWorktreeIds,
      workspaceStatuses,
      sortBy: 'recent',
      hideMainWorktrees: true,
      repoMap
    })
    expect(hidden.get('in-review')?.map((w) => w.id)).toEqual([])
    expect(primary.workspaceStatus).toBe('in-review')

    const shown = groupWorkspaceKanbanWorktrees({
      worktrees,
      visibleWorktreeIds,
      workspaceStatuses,
      sortBy: 'recent',
      hideMainWorktrees: false,
      repoMap
    })
    expect(shown.get('in-review')?.map((w) => w.id)).toEqual(['git-repo::/repos/app'])
    expect(shown.get('in-progress')?.map((w) => w.id)).toEqual(['git-repo::/repos/app-task'])
  })
})
