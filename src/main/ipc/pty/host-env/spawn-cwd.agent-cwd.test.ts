import { describe, expect, it } from 'vitest'
import type { Store } from '../../../persistence/loading-store/store'
import { resolvePtySpawnStartupCwd } from './spawn-cwd'

function makeStore(agentCwd?: string): Store {
  const worktreeMeta = new Map([
    [
      'repo-b::/tasks/task-1/repo-b',
      {
        projectId: 'proj-1',
        taskFolderRoot: '/tasks/task-1',
        hostId: 'local' as const
      }
    ]
  ])
  const projects = [
    {
      id: 'proj-1',
      displayName: 'Multi',
      badgeColor: '#64748b',
      sourceRepoIds: ['repo-b'],
      createdAt: 1,
      updatedAt: 1,
      ...(agentCwd ? { config: { agentCwd } } : {})
    }
  ]
  return {
    getWorktreeMetaForHost: (id: string) => worktreeMeta.get(id),
    getProjects: () => projects,
    getProjectHostSetups: () => []
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: resolvePtySpawnStartupCwd only reads project metadata and worktree meta for non-folder worktrees.
  } as unknown as Store
}

describe('resolvePtySpawnStartupCwd project agentCwd', () => {
  const worktreeId = 'repo-b::/tasks/task-1/repo-b'

  it('uses configured agentCwd for agent launches while leaving plain terminals at task root', () => {
    const store = makeStore('repo-a')
    expect(
      resolvePtySpawnStartupCwd(store, worktreeId, undefined, undefined, null, {
        isAgentLaunch: true
      })
    ).toBe('/tasks/task-1/repo-a')
    expect(
      resolvePtySpawnStartupCwd(store, worktreeId, '/tasks/task-1/repo-b', undefined, null, {
        isAgentLaunch: true
      })
    ).toBe('/tasks/task-1/repo-a')
    expect(
      resolvePtySpawnStartupCwd(store, worktreeId, undefined, undefined, null, {
        isAgentLaunch: false
      })
    ).toBe('/tasks/task-1')
    expect(
      resolvePtySpawnStartupCwd(store, worktreeId, '/tasks/task-1/repo-c', undefined, null, {
        isAgentLaunch: true
      })
    ).toBe('/tasks/task-1/repo-c')
  })

  it('keeps agentCwd when it targets the anchor checkout and falls back to task root when missing', () => {
    expect(
      resolvePtySpawnStartupCwd(makeStore('repo-b'), worktreeId, undefined, undefined, null, {
        isAgentLaunch: true
      })
    ).toBe('/tasks/task-1/repo-b')

    expect(
      resolvePtySpawnStartupCwd(
        makeStore('repo-missing'),
        worktreeId,
        undefined,
        {
          directoryExists: (dir) => dir === '/tasks/task-1'
        },
        null,
        { isAgentLaunch: true }
      )
    ).toBe('/tasks/task-1')
  })

  it('falls back to task root for anchor-checkout agent launches when agentCwd is unset or invalid', () => {
    expect(
      resolvePtySpawnStartupCwd(
        makeStore(undefined),
        worktreeId,
        '/tasks/task-1/repo-b',
        undefined,
        null,
        {
          isAgentLaunch: true
        }
      )
    ).toBe('/tasks/task-1')
    expect(
      resolvePtySpawnStartupCwd(
        makeStore('../escape'),
        worktreeId,
        '/tasks/task-1/repo-b',
        undefined,
        null,
        { isAgentLaunch: true }
      )
    ).toBe('/tasks/task-1')
    expect(
      resolvePtySpawnStartupCwd(
        makeStore(''),
        worktreeId,
        '/tasks/task-1/repo-b',
        undefined,
        null,
        {
          isAgentLaunch: true
        }
      )
    ).toBe('/tasks/task-1')
  })

  it('keeps checkout-relative resolution for plain terminals and explicit relative agent cwds', () => {
    expect(
      resolvePtySpawnStartupCwd(makeStore('repo-a'), worktreeId, 'subdir', undefined, null, {
        isAgentLaunch: false
      })
    ).toBe('/tasks/task-1/repo-b/subdir')
    expect(
      resolvePtySpawnStartupCwd(makeStore('repo-a'), worktreeId, 'subdir', undefined, null, {
        isAgentLaunch: true
      })
    ).toBe('/tasks/task-1/repo-b/subdir')
  })

  it('returns the configured agentCwd for SSH launches without running the local missing-dir fallback', () => {
    expect(
      resolvePtySpawnStartupCwd(
        makeStore('repo-a'),
        worktreeId,
        undefined,
        {
          // Simulate desktop filesystem having the checkout path but not the remote member directory.
          directoryExists: (dir) => dir === '/tasks/task-1/repo-b'
        },
        'ssh-conn-1',
        { isAgentLaunch: true }
      )
    ).toBe('/tasks/task-1/repo-a')
  })
})
