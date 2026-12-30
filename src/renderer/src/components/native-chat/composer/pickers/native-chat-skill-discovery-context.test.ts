import { describe, expect, it } from 'vitest'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import {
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

type Repo = NativeChatSkillStateInputs['repos'][number]
type Worktree = NativeChatSkillStateInputs['worktreesByRepo'][string][number]

const repo = (overrides: Partial<Repo> = {}): Repo => ({
  id: 'repo-1',
  path: '/work/shop',
  displayName: 'shop',
  badgeColor: '#000',
  addedAt: 0,
  ...overrides
})

const worktree = (overrides: Partial<Worktree> = {}): Worktree => ({
  id: 'repo-1::/work/shop',
  repoId: 'repo-1',
  path: '/work/shop',
  head: '',
  branch: 'refs/heads/main',
  isBare: false,
  isMainWorktree: true,
  displayName: 'shop',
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
})

describe('resolveNativeChatSkillDiscoveryContext', () => {
  it("reads the picked host's copy of a repo that has no worktree", () => {
    const state = baseState({
      repos: [repo(), repo({ path: '/srv/shop', executionHostId: 'runtime:env-1' })]
    })
    const targetOn = (hostId: ExecutionHostId) => {
      const context = resolveNativeChatSkillDiscoveryContext(state, 'start-page:1', undefined, {
        hostId,
        repoId: 'repo-1'
      })
      return [context?.runtimeTarget, context?.discoveryTarget]
    }

    expect(targetOn('local')).toEqual([{ kind: 'local' }, { cwd: '/work/shop' }])
    expect(targetOn('runtime:env-1')).toEqual([
      { kind: 'environment', environmentId: 'env-1' },
      { cwd: '/srv/shop' }
    ])
    // A host without the repo must not read another host's folder.
    expect(targetOn('runtime:env-2')).toEqual([
      { kind: 'environment', environmentId: 'env-2' },
      { sourceKinds: ['home', 'bundled', 'plugin'] }
    ])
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

    // Without an explicit host, ambiguous twins stay refused.
    expect(resolveNativeChatSkillDiscoveryContext(state, 'start-page:1', twinId)).toBeNull()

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

  it("never scans a server's own disk for a project on the server's SSH target", () => {
    const nestedRepo = (connectionId: string) =>
      repo({ path: '/srv/shop', executionHostId: 'runtime:env-1', connectionId })
    const nestedWorktree = worktree({
      id: 'repo-1::/srv/shop',
      path: '/srv/shop',
      hostId: 'ssh:t',
      runtimeOwnerEnvironmentId: 'env-1'
    })
    const kindFor = (repos: Repo[], worktrees: Worktree[]) =>
      resolveNativeChatSkillDiscoveryContext(
        baseState({ repos, worktreesByRepo: { 'repo-1': worktrees } }),
        'start-page:1',
        worktrees[0]?.id,
        { hostId: 'runtime:env-1', repoId: 'repo-1' }
      )?.executionHostKind

    expect(kindFor([nestedRepo('t')], [nestedWorktree])).toBe('ssh')
    expect(kindFor([nestedRepo('t')], [])).toBe('ssh')
    expect(kindFor([nestedRepo('t'), nestedRepo('u')], [])).toBe('ssh')
  })
})
