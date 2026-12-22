import { describe, expect, it } from 'vitest'
import type { WorktreeMeta } from '../../../../shared/worktree/meta-types'
import {
  resolveAgentLaunchCwdForWorktree,
  resolveExistingProjectAgentLaunchDirectory
} from './project-agent-cwd-lookup'

const contextSymbol = Symbol('context')

function createWorktreeMeta(overrides: Partial<WorktreeMeta>): WorktreeMeta {
  return {
    displayName: 'e2e',
    comment: '',
    linkedIssue: null,
    linkedPR: null,
    linkedLinearIssue: null,
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: 0,
    ...overrides
  }
}

class ContextBoundStore {
  [contextSymbol]: {
    worktreeMeta: Record<string, WorktreeMeta>
    projects: {
      id: string
      displayName: string
      badgeColor: string
      kind: 'git'
      sourceRepoIds: string[]
      createdAt: number
      updatedAt: number
      config: { agentCwd: string }
    }[]
  } = {
    worktreeMeta: {
      'repo-b::/task/repo-b': createWorktreeMeta({
        projectId: 'proj-b',
        taskFolderRoot: '/task'
      })
    },
    projects: [
      {
        id: 'proj-b',
        displayName: 'repo-b',
        badgeColor: '#737373',
        kind: 'git',
        sourceRepoIds: ['repo-b'],
        createdAt: 0,
        updatedAt: 0,
        config: { agentCwd: 'repo-a' }
      }
    ]
  }

  getWorktreeMetaForHost(worktreeId: string): WorktreeMeta | undefined {
    return this[contextSymbol].worktreeMeta[worktreeId]
  }

  getProjects() {
    return this[contextSymbol].projects
  }
}

describe('resolveAgentLaunchCwdForWorktree', () => {
  it('preserves store receiver binding when reading host-qualified worktree metadata', () => {
    const store = new ContextBoundStore()

    expect(
      resolveAgentLaunchCwdForWorktree(store, {
        worktreeId: 'repo-b::/task/repo-b',
        repoId: 'repo-b',
        worktreePath: '/task/repo-b',
        connectionId: null
      })
    ).toBe('/task/repo-a')
  })
})

describe('resolveExistingProjectAgentLaunchDirectory', () => {
  it('returns the resolved subdirectory when distinct from taskFolderRoot and present', async () => {
    const store = new ContextBoundStore()
    await expect(
      resolveExistingProjectAgentLaunchDirectory(
        store,
        {
          worktreeId: 'repo-b::/task/repo-b',
          repoId: 'repo-b',
          worktreePath: '/task/repo-b',
          taskFolderRoot: '/task',
          connectionId: null
        },
        async () => true
      )
    ).resolves.toBe('/task/repo-a')
  })

  it('returns undefined when the configured subdirectory does not exist', async () => {
    const store = new ContextBoundStore()
    await expect(
      resolveExistingProjectAgentLaunchDirectory(
        store,
        {
          worktreeId: 'repo-b::/task/repo-b',
          repoId: 'repo-b',
          worktreePath: '/task/repo-b',
          taskFolderRoot: '/task',
          connectionId: null
        },
        async () => false
      )
    ).resolves.toBeUndefined()
  })

  it('returns undefined without taskFolderRoot or when agentCwd is unset', async () => {
    const store = new ContextBoundStore()
    await expect(
      resolveExistingProjectAgentLaunchDirectory(
        store,
        { worktreeId: 'repo-b::/repo-b', repoId: 'repo-b', worktreePath: '/repo-b' },
        async () => true
      )
    ).resolves.toBeUndefined()
    await expect(
      resolveExistingProjectAgentLaunchDirectory(
        { getProjects: () => [] },
        {
          worktreeId: 'repo-b::/task/repo-b',
          repoId: 'repo-b',
          worktreePath: '/task/repo-b',
          taskFolderRoot: '/task'
        },
        async () => true
      )
    ).resolves.toBeUndefined()
  })
})
