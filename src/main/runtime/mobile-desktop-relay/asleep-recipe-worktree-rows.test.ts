import { describe, expect, it } from 'vitest'
import {
  asleepRecipeWorktreeRows,
  isRecipeEnvironmentAsleep,
  markRelayedWorktreesAsleep,
  resolveRelayedWorktreesForPhone
} from './asleep-recipe-worktree-rows'
import type { MobileRelayServerWorktreeRow } from '../../../shared/remote-runtime/relay/mobile-relay-hosts-contract'

const suspended = {
  runtimeEnvironmentId: 'env-1',
  workspaceId: 'repo::/wt',
  workspaceName: 'payments',
  repoId: 'repo',
  recipeId: 'linux-box',
  recipe: { id: 'linux-box', name: 'Linux box', create: 'create.sh' },
  status: 'suspended' as const
}

describe('asleepRecipeWorktreeRows', () => {
  it('builds an inactive phone row without the desktop checkout path', () => {
    const rows = asleepRecipeWorktreeRows('env-1', [suspended])
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({
      hostId: 'runtime:env-1',
      worktreeId: 'repo::/wt',
      repoId: 'repo',
      displayName: 'payments',
      path: '',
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
      }
    ])
    expect(rows.map((row) => row.worktreeId)).toEqual(['a'])
  })

  it('takes the VM repository from the attached workspace id, not the recipe source repo', () => {
    const rows = asleepRecipeWorktreeRows('env-1', [
      { ...suspended, repoId: 'source-repo', workspaceId: 'vm-repo::/home/me/payments' }
    ])
    expect(rows[0]).toMatchObject({
      worktreeId: 'vm-repo::/home/me/payments',
      repoId: 'vm-repo',
      path: ''
    })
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

describe('isRecipeEnvironmentAsleep', () => {
  it('reads suspended and resume_failed from the VM record, not transport health', () => {
    expect(isRecipeEnvironmentAsleep('env-1', [suspended])).toBe(true)
    expect(isRecipeEnvironmentAsleep('env-1', [{ ...suspended, status: 'resume_failed' }])).toBe(
      true
    )
    expect(isRecipeEnvironmentAsleep('env-1', [{ ...suspended, status: 'running' }])).toBe(false)
    expect(isRecipeEnvironmentAsleep('env-1', [])).toBe(false)
  })
})

describe('resolveRelayedWorktreesForPhone', () => {
  it('builds from the VM record when suspended and the cache is null or empty', () => {
    for (const cached of [null, []]) {
      const resolved = resolveRelayedWorktreesForPhone(cached, 'env-1', [suspended])
      expect(resolved.asleep).toBe(true)
      expect(resolved.worktrees).toHaveLength(1)
      expect(resolved.worktrees?.[0]).toMatchObject({
        worktreeId: 'repo::/wt',
        status: 'inactive',
        displayName: 'payments',
        path: ''
      })
    }
  })

  it('marks a stale live cache inactive while the VM record is asleep', () => {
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
    const resolved = resolveRelayedWorktreesForPhone(cached, 'env-1', [
      { ...suspended, status: 'resume_failed' }
    ])
    expect(resolved.asleep).toBe(true)
    expect(resolved.worktrees?.[0]).toMatchObject({
      worktreeId: 'wt',
      status: 'inactive',
      liveTerminalCount: 0,
      agents: []
    })
  })

  it('leaves a live host cache unchanged and does not invent rows without a VM record', () => {
    const cached = [
      {
        hostId: 'runtime:env-1',
        worktreeId: 'wt',
        status: 'working'
      } as MobileRelayServerWorktreeRow
    ]
    expect(resolveRelayedWorktreesForPhone(cached, 'env-1', [])).toEqual({
      worktrees: cached,
      asleep: false
    })
    expect(resolveRelayedWorktreesForPhone(null, 'env-1', [])).toEqual({
      worktrees: null,
      asleep: false
    })
    expect(resolveRelayedWorktreesForPhone([], 'env-1', [])).toEqual({
      worktrees: [],
      asleep: false
    })
  })

  it('keeps tooLarge alongside asleep VM-record rows, and alone for live hosts', () => {
    const cached = [
      {
        hostId: 'runtime:env-1',
        worktreeId: 'stale',
        status: 'working'
      } as MobileRelayServerWorktreeRow
    ]
    const asleep = resolveRelayedWorktreesForPhone(cached, 'env-1', [suspended], {
      tooLarge: true
    })
    expect(asleep.tooLarge).toBe(true)
    expect(asleep.asleep).toBe(true)
    expect(asleep.worktrees?.[0]).toMatchObject({ worktreeId: 'repo::/wt', path: '' })

    expect(resolveRelayedWorktreesForPhone(cached, 'env-1', [], { tooLarge: true })).toEqual({
      worktrees: null,
      asleep: false,
      tooLarge: true
    })
  })
})
