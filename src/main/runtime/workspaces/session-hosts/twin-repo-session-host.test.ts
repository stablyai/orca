import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import { createRepoRowExecutionHostLookup } from '../../../../shared/execution-host/worktree-execution-host-resolution'
import { getDefaultWorkspaceSession } from '../../../../shared/orca-profiles/constants'
import type { Repo } from '../../../../shared/repository/repo-types'
import { isLayoutCacheOracleError } from '../../../../shared/workspace-layout/layout-cache-oracle-diff'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import { worktreeWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import type { CachedWorktreeHost, TwinRepoHostRow } from './twin-repo-session-host'

const SSH_BOX: ExecutionHostId = 'ssh:box'
const SSH_ALPHA: ExecutionHostId = 'ssh:alpha'
const RUNTIME_A: ExecutionHostId = 'runtime:env-a'
const EMPTY_SESSION = getDefaultWorkspaceSession()

function makeRepo(
  id: string,
  executionHostId: ExecutionHostId,
  connectionId: string | null = null
): Repo {
  return {
    id,
    path: `/repos/${id}`,
    displayName: id,
    badgeColor: '#000',
    addedAt: 1,
    connectionId,
    executionHostId
  }
}

function makeSessionWithTab(worktreeId: string, tabId = 'tab-1'): WorkspaceSessionState {
  const session = getDefaultWorkspaceSession()
  session.tabsByWorktree[worktreeId] = [
    {
      id: tabId,
      ptyId: null,
      worktreeId,
      title: tabId,
      customTitle: null,
      color: null,
      sortOrder: 0,
      createdAt: 1
    }
  ]
  return session
}

function createTestRuntimeStore(overrides: Partial<RuntimeStore>): RuntimeStore {
  return {
    getRepos: () => [],
    getRepo: () => undefined,
    addRepo: () => {},
    updateRepo: () => null,
    getAllWorktreeMeta: () => ({}),
    getWorktreeMeta: () => undefined,
    setWorktreeMeta: () => ({
      displayName: '',
      comment: '',
      isUnread: false,
      isPinned: false,
      sortOrder: 0,
      isArchived: false,
      linkedIssue: null,
      linkedPR: null,
      linkedLinearIssue: null,
      lastActivityAt: 0
    }),
    removeWorktreeMeta: () => {},
    getGitHubCache: () => ({ pr: {}, issue: {} }),
    getSettings: () => ({
      workspaceDir: '',
      nestWorkspaces: false,
      refreshLocalBaseRefOnWorktreeCreate: false,
      branchPrefix: 'git-user',
      branchPrefixCustom: ''
    }),
    ...overrides
  }
}

async function loadModules(options: { layoutOwnerIsMain: boolean; oracle: boolean }) {
  vi.resetModules()
  vi.stubEnv('ORCA_LAYOUT_CACHE_ORACLE', options.oracle ? '1' : '')
  vi.doMock('../../../../shared/workspace-layout/layout-owner-switch', () => ({
    ORCA_LAYOUT_OWNER_IS_MAIN: options.layoutOwnerIsMain
  }))
  const twin = await import('./twin-repo-session-host')
  const controller = await import('./runtime-workspace-session-controller')
  return { ...twin, ...controller }
}

afterEach(() => {
  vi.unstubAllEnvs()
  vi.doUnmock('../../../../shared/workspace-layout/layout-owner-switch')
})

describe('resolveTwinRepoSessionHostId (switch-on with full-recompute oracle)', () => {
  it('indexes repos by list identity and reflects twin additions/removals when the list changes', async () => {
    const { resolveTwinRepoSessionHostId } = await loadModules({
      layoutOwnerIsMain: true,
      oracle: true
    })
    const sessions = new Map<string, WorkspaceSessionState>([
      [LOCAL_EXECUTION_HOST_ID, getDefaultWorkspaceSession()],
      [SSH_BOX, makeSessionWithTab('r-twin::/w1')]
    ])
    const hostIds: ExecutionHostId[] = [LOCAL_EXECUTION_HOST_ID, SSH_BOX]
    const store = {
      getWorkspaceSession: (hostId?: string | null) =>
        sessions.get(hostId ?? LOCAL_EXECUTION_HOST_ID) ?? EMPTY_SESSION,
      getWorkspaceSessionHostIds: (): ExecutionHostId[] => [...hostIds]
    }

    const reposV1: TwinRepoHostRow[] = [
      makeRepo('r-single', LOCAL_EXECUTION_HOST_ID),
      makeRepo('r-same-host', LOCAL_EXECUTION_HOST_ID),
      makeRepo('r-same-host', LOCAL_EXECUTION_HOST_ID),
      makeRepo('r-twin', LOCAL_EXECUTION_HOST_ID),
      makeRepo('r-twin', SSH_BOX, 'box')
    ]

    expect(resolveTwinRepoSessionHostId(store, reposV1, 'r-single', 'r-single::/w1', null)).toBe(
      null
    )
    expect(
      resolveTwinRepoSessionHostId(store, reposV1, 'r-same-host', 'r-same-host::/w1', null)
    ).toBe(null)
    expect(resolveTwinRepoSessionHostId(store, reposV1, 'r-twin', 'r-twin::/w1', null)).toBe(
      SSH_BOX
    )
    expect(resolveTwinRepoSessionHostId(store, reposV1, 'r-twin', 'r-twin::/w1', null)).toBe(
      SSH_BOX
    )

    const reposV2: TwinRepoHostRow[] = [
      makeRepo('r-single', LOCAL_EXECUTION_HOST_ID),
      makeRepo('r-single', SSH_BOX, 'box'),
      makeRepo('r-twin', LOCAL_EXECUTION_HOST_ID)
    ]
    expect(resolveTwinRepoSessionHostId(store, reposV2, 'r-twin', 'r-twin::/w1', null)).toBe(null)
    expect(resolveTwinRepoSessionHostId(store, reposV2, 'r-single', 'r-single::/w1', null)).toBe(
      LOCAL_EXECUTION_HOST_ID
    )
  })

  it('invalidates the per-worktree twin memo across partition writes, host-set changes, and worktree listings', async () => {
    const { resolveTwinRepoSessionHostId } = await loadModules({
      layoutOwnerIsMain: true,
      oracle: true
    })
    const worktreeId = 'repo-a::/wt/1'
    const otherWorktreeId = 'repo-a::/wt/2'
    const repos: TwinRepoHostRow[] = [
      makeRepo('repo-a', LOCAL_EXECUTION_HOST_ID),
      makeRepo('repo-a', SSH_BOX, 'box'),
      makeRepo('repo-a', RUNTIME_A)
    ]
    let hostIds: ExecutionHostId[] = [LOCAL_EXECUTION_HOST_ID, SSH_BOX]
    const sessions = new Map<string, WorkspaceSessionState>([
      [LOCAL_EXECUTION_HOST_ID, getDefaultWorkspaceSession()],
      [SSH_BOX, makeSessionWithTab(worktreeId)]
    ])
    const store = {
      getWorkspaceSession: (hostId?: string | null) =>
        sessions.get(hostId ?? LOCAL_EXECUTION_HOST_ID) ?? EMPTY_SESSION,
      getWorkspaceSessionHostIds: (): ExecutionHostId[] => [...hostIds]
    }
    const listedBoth: CachedWorktreeHost[] = [
      { id: worktreeId, hostId: LOCAL_EXECUTION_HOST_ID },
      { id: worktreeId, hostId: SSH_BOX }
    ]

    expect(resolveTwinRepoSessionHostId(store, repos, 'repo-a', worktreeId, listedBoth)).toBe(
      SSH_BOX
    )
    expect(resolveTwinRepoSessionHostId(store, repos, 'repo-a', worktreeId, listedBoth)).toBe(
      SSH_BOX
    )

    // Unrelated write to local partition does not alter worktreeId's route.
    sessions.set(LOCAL_EXECUTION_HOST_ID, makeSessionWithTab(otherWorktreeId))
    expect(resolveTwinRepoSessionHostId(store, repos, 'repo-a', worktreeId, listedBoth)).toBe(
      SSH_BOX
    )

    // Non-tab worktreeKeyed write on local (scoped key) flips primary to local.
    sessions.set(LOCAL_EXECUTION_HOST_ID, {
      ...sessions.get(LOCAL_EXECUTION_HOST_ID)!,
      lastVisitedAtByWorktreeId: { [worktreeWorkspaceKey(worktreeId)]: 42 }
    })
    expect(resolveTwinRepoSessionHostId(store, repos, 'repo-a', worktreeId, listedBoth)).toBe(
      LOCAL_EXECUTION_HOST_ID
    )

    // Removing worktreeId from local reverts route to ssh:box.
    sessions.set(LOCAL_EXECUTION_HOST_ID, makeSessionWithTab(otherWorktreeId))
    expect(resolveTwinRepoSessionHostId(store, repos, 'repo-a', worktreeId, listedBoth)).toBe(
      SSH_BOX
    )

    // Adding ssh:alpha (sorts before ssh:box) invalidates and wins primary.
    hostIds = [LOCAL_EXECUTION_HOST_ID, SSH_BOX, SSH_ALPHA]
    sessions.set(SSH_ALPHA, makeSessionWithTab(worktreeId))
    const listedWithAlpha: CachedWorktreeHost[] = [
      ...listedBoth,
      { id: worktreeId, hostId: SSH_ALPHA }
    ]
    expect(resolveTwinRepoSessionHostId(store, repos, 'repo-a', worktreeId, listedWithAlpha)).toBe(
      SSH_ALPHA
    )

    // Removing ssh:alpha from the host set reverts to ssh:box.
    hostIds = [LOCAL_EXECUTION_HOST_ID, SSH_BOX]
    sessions.delete(SSH_ALPHA)
    expect(resolveTwinRepoSessionHostId(store, repos, 'repo-a', worktreeId, listedWithAlpha)).toBe(
      SSH_BOX
    )

    // Listing contradicting saved host (only runtime owner listed) routes to runtime owner.
    const listedOnlyRuntime: CachedWorktreeHost[] = [
      { id: worktreeId, hostId: LOCAL_EXECUTION_HOST_ID, runtimeOwnerEnvironmentId: 'env-a' }
    ]
    expect(
      resolveTwinRepoSessionHostId(store, repos, 'repo-a', worktreeId, listedOnlyRuntime)
    ).toBe(RUNTIME_A)

    // Alternating with null cachedWorktrees keeps exact answers for both.
    expect(resolveTwinRepoSessionHostId(store, repos, 'repo-a', worktreeId, null)).toBe(SSH_BOX)
    expect(
      resolveTwinRepoSessionHostId(store, repos, 'repo-a', worktreeId, listedOnlyRuntime)
    ).toBe(RUNTIME_A)
  })

  it('throws LayoutCacheOracleError when cached state diverges from a full recompute', async () => {
    const { resolveTwinRepoSessionHostId, RuntimeWorkspaceSessionController } = await loadModules({
      layoutOwnerIsMain: true,
      oracle: true
    })
    const worktreeId = 'repo-a::/wt/1'
    const repos: Repo[] = [
      makeRepo('repo-a', LOCAL_EXECUTION_HOST_ID),
      makeRepo('repo-a', SSH_BOX, 'box')
    ]
    const localSession = getDefaultWorkspaceSession()
    const sshSession = makeSessionWithTab(worktreeId)
    const hostIds: ExecutionHostId[] = [LOCAL_EXECUTION_HOST_ID, SSH_BOX]
    const store = {
      getWorkspaceSession: (hostId?: string | null) =>
        hostId === SSH_BOX ? sshSession : localSession,
      getWorkspaceSessionHostIds: (): ExecutionHostId[] => hostIds
    }

    expect(resolveTwinRepoSessionHostId(store, repos, 'repo-a', worktreeId, null)).toBe(SSH_BOX)

    const expectOracleFailure = (run: () => unknown, pattern: RegExp): void => {
      let caught: unknown
      try {
        run()
      } catch (error) {
        caught = error
      }
      expect(isLayoutCacheOracleError(caught)).toBe(true)
      expect(caught instanceof Error ? caught.message : '').toMatch(pattern)
    }

    // Forbidden in-place mutation of a cached session object triggers the oracle.
    localSession.tabsByWorktree[worktreeId] =
      makeSessionWithTab(worktreeId).tabsByWorktree[worktreeId]!
    expectOracleFailure(
      () => resolveTwinRepoSessionHostId(store, repos, 'repo-a', worktreeId, null),
      /twin-repo-session-host.*cached "ssh:box" != full "local"/s
    )

    // Stale getRepoRegistrations disagreeing with getRepos() also triggers the controller oracle.
    const staleStore = createTestRuntimeStore({
      getRepo: () => repos[0],
      getRepos: () => repos,
      getRepoRegistrations: () => [repos[0]!],
      getWorkspaceSession: (hostId?: string | null) =>
        hostId === SSH_BOX ? sshSession : getDefaultWorkspaceSession(),
      getWorkspaceSessionHostIds: (): ExecutionHostId[] => hostIds
    })
    const controller = new RuntimeWorkspaceSessionController({
      getStore: () => staleStore,
      resolveFolderConnectionId: () => null,
      hasRuntimeOwnedPtyCandidate: () => false
    })
    expectOracleFailure(
      () => controller.tryGetHostId(worktreeId),
      /twin-repo-session-host.*cached null != full "ssh:box"/s
    )
  })

  it('routes through RuntimeWorkspaceSessionController identically with or without getRepoRegistrations', async () => {
    const { RuntimeWorkspaceSessionController } = await loadModules({
      layoutOwnerIsMain: true,
      oracle: true
    })
    const repos: Repo[] = [
      makeRepo('repo-local', LOCAL_EXECUTION_HOST_ID),
      makeRepo('repo-ssh', SSH_BOX, 'box'),
      makeRepo('repo-twin', LOCAL_EXECUTION_HOST_ID),
      makeRepo('repo-twin', SSH_BOX, 'box')
    ]
    const lookup = createRepoRowExecutionHostLookup(repos)
    const localSession = makeSessionWithTab('repo-local::/w1')
    const sshSession = makeSessionWithTab('repo-twin::/w1')
    const baseOverrides: Partial<RuntimeStore> = {
      getRepo: (id) => lookup.rowsFor(id)[0],
      getRepos: () => repos,
      getWorkspaceSession: (hostId) => (hostId === SSH_BOX ? sshSession : localSession),
      getWorkspaceSessionHostIds: (): ExecutionHostId[] => [LOCAL_EXECUTION_HOST_ID, SSH_BOX]
    }
    const indexedStore = createTestRuntimeStore({
      ...baseOverrides,
      getRepoRegistrations: (id: string) => lookup.rowsFor(id)
    })
    const fallbackStore = createTestRuntimeStore(baseOverrides)
    const indexedController = new RuntimeWorkspaceSessionController({
      getStore: () => indexedStore,
      resolveFolderConnectionId: () => null,
      hasRuntimeOwnedPtyCandidate: () => false
    })
    const fallbackController = new RuntimeWorkspaceSessionController({
      getStore: () => fallbackStore,
      resolveFolderConnectionId: () => null,
      hasRuntimeOwnedPtyCandidate: () => false
    })

    for (const wt of ['repo-local::/w1', 'repo-ssh::/w1', 'repo-twin::/w1', 'unknown::/w1']) {
      expect(indexedController.tryGetHostId(wt)).toBe(fallbackController.tryGetHostId(wt))
    }
    expect(indexedController.tryGetHostId('repo-local::/w1')).toBe(LOCAL_EXECUTION_HOST_ID)
    expect(indexedController.tryGetHostId('repo-ssh::/w1')).toBe(SSH_BOX)
    expect(indexedController.tryGetHostId('repo-twin::/w1')).toBe(SSH_BOX)
    expect(indexedController.tryGetHostId('unknown::/w1')).toBe(LOCAL_EXECUTION_HOST_ID)
  })
})

describe('host-id routing with switch off (ORCA_LAYOUT_OWNER_IS_MAIN = false)', () => {
  it('leaves switch-off routing untouched without twin memoization', async () => {
    const { resolveTwinRepoSessionHostId, RuntimeWorkspaceSessionController } = await loadModules({
      layoutOwnerIsMain: false,
      oracle: false
    })
    const worktreeId = 'repo-twin::/w1'
    const repos: Repo[] = [
      makeRepo('repo-twin', LOCAL_EXECUTION_HOST_ID),
      makeRepo('repo-twin', SSH_BOX, 'box')
    ]
    const localSession = getDefaultWorkspaceSession()
    const sshSession = makeSessionWithTab(worktreeId)
    const hostIds: ExecutionHostId[] = [LOCAL_EXECUTION_HOST_ID, SSH_BOX]
    const getWorkspaceSessionHostIds = vi.fn((): ExecutionHostId[] => hostIds)
    const store = createTestRuntimeStore({
      getRepo: () => repos[0],
      getRepos: () => repos,
      getWorkspaceSession: (hostId) => (hostId === SSH_BOX ? sshSession : localSession),
      getWorkspaceSessionHostIds
    })
    const controller = new RuntimeWorkspaceSessionController({
      getStore: () => store,
      resolveFolderConnectionId: () => null,
      hasRuntimeOwnedPtyCandidate: () => false
    })

    expect(controller.tryGetHostId(worktreeId)).toBe(LOCAL_EXECUTION_HOST_ID)
    expect(getWorkspaceSessionHostIds).toHaveBeenCalledTimes(1)

    expect(resolveTwinRepoSessionHostId(store, repos, 'repo-twin', worktreeId, null)).toBe(SSH_BOX)
    localSession.tabsByWorktree[worktreeId] =
      makeSessionWithTab(worktreeId).tabsByWorktree[worktreeId]!
    expect(resolveTwinRepoSessionHostId(store, repos, 'repo-twin', worktreeId, null)).toBe(
      LOCAL_EXECUTION_HOST_ID
    )
  })
})
