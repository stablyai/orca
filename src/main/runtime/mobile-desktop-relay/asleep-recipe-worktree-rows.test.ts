import { describe, expect, it } from 'vitest'
import {
  asleepRecipeWorktreeRows,
  isAsleepRelayHostHealth,
  markRelayedWorktreesAsleep,
  resolveRelayedWorktreesForPhone
} from './asleep-recipe-worktree-rows'
import type { MobileRelayServerWorktreeRow } from '../../../shared/remote-runtime/relay/mobile-relay-hosts-contract'

describe('asleepRecipeWorktreeRows', () => {
  it('builds an inactive phone row from a suspended recipe VM record', () => {
    const rows = asleepRecipeWorktreeRows('env-1', [
      {
        runtimeEnvironmentId: 'env-1',
        workspaceId: 'repo::/wt',
        workspaceName: 'payments',
        repoId: 'repo',
        repoPath: '/srv/repo',
        recipeId: 'linux-box',
        recipe: { id: 'linux-box', name: 'Linux box', create: 'create.sh' },
        status: 'suspended'
      }
    ])
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({
      hostId: 'runtime:env-1',
      worktreeId: 'repo::/wt',
      repoId: 'repo',
      displayName: 'payments',
      path: '/srv/repo',
      status: 'inactive',
      isActive: false,
      unread: false,
      liveTerminalCount: 0,
      hasAttachedPty: false,
      linkedPR: null,
      agents: []
    })
  })

  it('includes resume_failed and skips other environments or non-asleep statuses', () => {
    const rows = asleepRecipeWorktreeRows('env-1', [
      {
        runtimeEnvironmentId: 'env-1',
        workspaceId: 'a',
        recipeId: 'r',
        status: 'resume_failed'
      },
      {
        runtimeEnvironmentId: 'env-1',
        workspaceId: 'b',
        recipeId: 'r',
        status: 'running'
      },
      {
        runtimeEnvironmentId: 'env-other',
        workspaceId: 'c',
        recipeId: 'r',
        status: 'suspended'
      },
      {
        runtimeEnvironmentId: 'env-1',
        workspaceId: undefined,
        recipeId: 'r',
        status: 'suspended'
      }
    ])
    expect(rows.map((row) => row.worktreeId)).toEqual(['a'])
  })
})

describe('markRelayedWorktreesAsleep', () => {
  it('clears live activity so a suspended host never reads as active', () => {
    const live = {
      hostId: 'runtime:env-1',
      worktreeId: 'wt',
      status: 'working',
      isActive: true,
      unread: true,
      liveTerminalCount: 2,
      hasAttachedPty: true,
      agents: [{ paneKey: 'p' }],
      hasHostSidebarActivity: true,
      preview: 'still typing'
    } as unknown as MobileRelayServerWorktreeRow
    expect(markRelayedWorktreesAsleep([live])[0]).toMatchObject({
      worktreeId: 'wt',
      status: 'inactive',
      isActive: false,
      unread: false,
      liveTerminalCount: 0,
      hasAttachedPty: false,
      agents: [],
      hasHostSidebarActivity: false,
      preview: 'still typing'
    })
  })
})

describe('isAsleepRelayHostHealth', () => {
  it('recognizes suspended and resume_failed only', () => {
    expect(isAsleepRelayHostHealth('suspended')).toBe(true)
    expect(isAsleepRelayHostHealth('resume_failed')).toBe(true)
    expect(isAsleepRelayHostHealth('available')).toBe(false)
    expect(isAsleepRelayHostHealth('error')).toBe(false)
  })
})

describe('resolveRelayedWorktreesForPhone', () => {
  it('builds from the VM record when suspended and the cache is empty', () => {
    const rows = resolveRelayedWorktreesForPhone('suspended', null, 'env-1', [
      {
        runtimeEnvironmentId: 'env-1',
        workspaceId: 'wt',
        workspaceName: 'sleepy',
        recipeId: 'r',
        status: 'suspended'
      }
    ])
    expect(rows).toHaveLength(1)
    expect(rows?.[0]).toMatchObject({ worktreeId: 'wt', status: 'inactive', displayName: 'sleepy' })
  })

  it('marks a stale live cache inactive while the host is asleep', () => {
    const cached = [
      {
        hostId: 'runtime:env-1',
        worktreeId: 'wt',
        status: 'working',
        liveTerminalCount: 1,
        hasAttachedPty: true,
        agents: [{ paneKey: 'p' }]
      } as unknown as MobileRelayServerWorktreeRow
    ]
    const rows = resolveRelayedWorktreesForPhone('resume_failed', cached, 'env-1', [])
    expect(rows?.[0]).toMatchObject({
      worktreeId: 'wt',
      status: 'inactive',
      liveTerminalCount: 0,
      agents: []
    })
  })

  it('leaves an available host cache unchanged and returns null when nothing to list', () => {
    const cached = [
      {
        hostId: 'runtime:env-1',
        worktreeId: 'wt',
        status: 'working'
      } as MobileRelayServerWorktreeRow
    ]
    expect(resolveRelayedWorktreesForPhone('available', cached, 'env-1', [])?.[0]).toMatchObject({
      status: 'working'
    })
    expect(resolveRelayedWorktreesForPhone('suspended', null, 'env-1', [])).toBeNull()
  })
})
