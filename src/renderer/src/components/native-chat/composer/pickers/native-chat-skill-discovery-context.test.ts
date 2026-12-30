import { describe, expect, it } from 'vitest'
import { FLOATING_TERMINAL_WORKTREE_ID } from '#shared/workspace/identity/floating-workspace-id'
import {
  isNativeChatSkillDiscoveryAwaitingDirectory,
  resolveNativeChatSkillDiscoveryContext,
  type NativeChatSkillStateInputs
} from './native-chat-skill-discovery-context'

function baseState(
  overrides: Partial<NativeChatSkillStateInputs> = {}
): NativeChatSkillStateInputs {
  return {
    activeRepoId: null,
    activeWorkspaceExecutionHostId: null,
    activeWorktreeId: null,
    detectedWorktreesByRepo: {},
    floatingWorkspacePath: null,
    folderWorkspaces: [],
    projectGroups: [],
    projects: [],
    repos: [],
    restoredRuntimeHostIdByWorkspaceSessionKey: {},
    settings: null,
    structuredSessionLaunchDirectoryByTabId: {},
    tabsByWorktree: {},
    unifiedTabsByWorktree: {},
    worktreesByRepo: {},
    ...overrides
  }
}

const repo = (overrides: Partial<NativeChatSkillStateInputs['repos'][number]> = {}) =>
  ({
    id: 'repo-1',
    path: '/work/shop',
    displayName: 'shop',
    badgeColor: '#000',
    addedAt: 0,
    ...overrides
  }) as NativeChatSkillStateInputs['repos'][number]

const worktree = (
  overrides: Partial<NativeChatSkillStateInputs['worktreesByRepo'][string][number]> = {}
) =>
  ({
    id: 'repo-1::/work/shop',
    repoId: 'repo-1',
    path: '/work/shop',
    branch: 'refs/heads/main',
    displayName: 'shop',
    lastActivityAt: 0,
    ...overrides
  }) as NativeChatSkillStateInputs['worktreesByRepo'][string][number]

describe('resolveNativeChatSkillDiscoveryContext', () => {
  it('resolves global skills for a projectless StartPage on the local host', () => {
    const context = resolveNativeChatSkillDiscoveryContext(baseState(), 'start-page:1', undefined, {
      hostId: 'local'
    })

    expect(context).toEqual({
      key: JSON.stringify(['local', null, 'local', null, null]),
      cwd: null,
      executionHostKind: 'local',
      runtimeTarget: { kind: 'local' },
      discoveryTarget: { sourceKinds: ['home', 'bundled', 'plugin'] }
    })
  })

  it('resolves global skills for a projectless StartPage on a paired runtime host', () => {
    const context = resolveNativeChatSkillDiscoveryContext(baseState(), 'start-page:1', undefined, {
      hostId: 'runtime:env-1'
    })

    expect(context).toEqual({
      key: JSON.stringify(['environment', 'env-1', 'runtime:env-1', null, null]),
      cwd: null,
      executionHostKind: 'runtime',
      runtimeTarget: { kind: 'environment', environmentId: 'env-1' },
      discoveryTarget: { sourceKinds: ['home', 'bundled', 'plugin'] }
    })
  })

  it('reports SSH hosts as unavailable for a projectless StartPage', () => {
    const context = resolveNativeChatSkillDiscoveryContext(baseState(), 'start-page:1', undefined, {
      hostId: 'ssh:build-box'
    })

    expect(context).toEqual({
      key: JSON.stringify(['ssh', 'ssh:build-box', null]),
      cwd: null,
      executionHostKind: 'ssh',
      runtimeTarget: { kind: 'local' },
      discoveryTarget: { sourceKinds: ['home', 'bundled', 'plugin'] }
    })
  })

  it('scans the selected repo directory when a StartPage project has no existing worktree yet', () => {
    const localState = baseState({ repos: [repo({ id: 'repo-1', path: '/work/shop' })] })
    const localContext = resolveNativeChatSkillDiscoveryContext(
      localState,
      'start-page:1',
      undefined,
      { hostId: 'local', repoId: 'repo-1' }
    )
    expect(localContext).toEqual({
      key: JSON.stringify(['local', null, 'local', null, '/work/shop']),
      cwd: '/work/shop',
      executionHostKind: 'local',
      runtimeTarget: { kind: 'local' },
      discoveryTarget: { cwd: '/work/shop' }
    })

    const remoteState = baseState({
      repos: [repo({ id: 'repo-1', path: '/srv/shop', executionHostId: 'runtime:env-1' })]
    })
    const remoteContext = resolveNativeChatSkillDiscoveryContext(
      remoteState,
      'start-page:1',
      undefined,
      { hostId: 'runtime:env-1', repoId: 'repo-1' }
    )
    expect(remoteContext).toEqual({
      key: JSON.stringify(['environment', 'env-1', 'runtime:env-1', null, '/srv/shop']),
      cwd: '/srv/shop',
      executionHostKind: 'runtime',
      runtimeTarget: { kind: 'environment', environmentId: 'env-1' },
      discoveryTarget: { cwd: '/srv/shop' }
    })
  })

  it('falls back to global skills when the selected StartPage repo is bare', () => {
    const state = baseState({
      repos: [repo({ id: 'repo-1', path: '/work/shop.git' })],
      worktreesByRepo: {
        'repo-1': [
          worktree({
            id: 'repo-1::/work/shop.git',
            path: '/work/shop.git',
            isBare: true,
            isMainWorktree: true
          })
        ]
      }
    })

    const context = resolveNativeChatSkillDiscoveryContext(state, 'start-page:1', undefined, {
      hostId: 'local',
      repoId: 'repo-1'
    })

    expect(context).toEqual({
      key: JSON.stringify(['local', null, 'local', null, null]),
      cwd: null,
      executionHostKind: 'local',
      runtimeTarget: { kind: 'local' },
      discoveryTarget: { sourceKinds: ['home', 'bundled', 'plugin'] }
    })
  })

  it('disambiguates a twin worktree on StartPage when an explicit launch hostId is supplied', () => {
    const twinId = 'repo-1::/work/shop'
    const state = baseState({
      repos: [
        repo({ id: 'repo-1', path: '/work/shop', executionHostId: 'local' }),
        repo({ id: 'repo-1', path: '/work/shop', executionHostId: 'runtime:env-1' })
      ],
      worktreesByRepo: {
        'repo-1': [
          worktree({ id: twinId, path: '/work/shop', hostId: 'local' }),
          worktree({
            id: twinId,
            path: '/work/shop',
            hostId: 'runtime:env-1',
            runtimeOwnerEnvironmentId: 'env-1'
          })
        ]
      }
    })

    // Without an explicit host (e.g. an ordinary tab), ambiguous twins stay refused.
    expect(
      resolveNativeChatSkillDiscoveryContext(
        {
          ...state,
          tabsByWorktree: {
            [twinId]: [
              { id: 'tab-1' } as NativeChatSkillStateInputs['tabsByWorktree'][string][number]
            ]
          }
        },
        'tab-1'
      )
    ).toBeNull()

    // With StartPage's explicit host selection, the chosen copy resolves cleanly.
    const context = resolveNativeChatSkillDiscoveryContext(state, 'start-page:1', twinId, {
      hostId: 'runtime:env-1',
      repoId: 'repo-1'
    })
    expect(context).toEqual({
      key: JSON.stringify(['environment', 'env-1', 'runtime:env-1', null, '/work/shop']),
      cwd: '/work/shop',
      executionHostKind: 'runtime',
      runtimeTarget: { kind: 'environment', environmentId: 'env-1' },
      discoveryTarget: { cwd: '/work/shop', worktreeId: twinId }
    })
  })

  it('preserves null for missing tabs and awaiting-pin floating tabs', () => {
    expect(resolveNativeChatSkillDiscoveryContext(baseState(), 'missing-tab')).toBeNull()

    const awaitingPinState = baseState({
      unifiedTabsByWorktree: {
        [FLOATING_TERMINAL_WORKTREE_ID]: [
          {
            id: 'floating-tab-1',
            entityId: 'session-1',
            contentType: 'agent-session',
            agentSessionAgent: 'claude'
          } as NativeChatSkillStateInputs['unifiedTabsByWorktree'][string][number]
        ]
      }
    })
    expect(resolveNativeChatSkillDiscoveryContext(awaitingPinState, 'floating-tab-1')).toBeNull()
    expect(isNativeChatSkillDiscoveryAwaitingDirectory(awaitingPinState, 'floating-tab-1')).toBe(
      true
    )
  })
})
