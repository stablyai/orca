// Perf contract (#55903, switchon census item 4): non-runtime tryGetHostId lookups must return
// before calling store.getWorkspaceSessionHostIds(), and getHydrationTargets twin-repo lookups
// must read keyed store.getRepoRegistrations(repoId) instead of scanning the full repos array.

import { describe, expect, it, vi } from 'vitest'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import { createRepoRowExecutionHostLookup } from '../../../../shared/execution-host/worktree-execution-host-resolution'
import { getDefaultWorkspaceSession } from '../../../../shared/orca-profiles/constants'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import { RuntimeWorkspaceSessionController } from './runtime-workspace-session-controller'

vi.mock('../../../../shared/workspace-layout/layout-owner-switch', () => ({
  ORCA_LAYOUT_OWNER_IS_MAIN: true
}))

const SSH_BOX: ExecutionHostId = 'ssh:box'
const RUNTIME_OLD: ExecutionHostId = 'runtime:env-old'
const RUNTIME_NEW: ExecutionHostId = 'runtime:env-new'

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
    setWorktreeMetaBatch: () => [],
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

describe('RuntimeWorkspaceSessionController host-id routing', () => {
  it('returns non-runtime preferred hosts in tryGetHostId without scanning session host ids while preserving runtime fallback', () => {
    const repos: Repo[] = [
      makeRepo('repo-local', LOCAL_EXECUTION_HOST_ID),
      makeRepo('repo-ssh', SSH_BOX, 'box'),
      makeRepo('repo-runtime', RUNTIME_NEW)
    ]
    const lookup = createRepoRowExecutionHostLookup(repos)
    const emptySession = getDefaultWorkspaceSession()

    const nonRuntimeStore = createTestRuntimeStore({
      getRepo: (id) => lookup.rowsFor(id)[0],
      getRepoRegistrations: (id) => lookup.rowsFor(id),
      getWorkspaceSession: () => emptySession,
      getWorkspaceSessionHostIds: () => {
        throw new Error('unexpected getWorkspaceSessionHostIds call for non-runtime host')
      }
    })
    const nonRuntimeController = new RuntimeWorkspaceSessionController({
      getStore: () => nonRuntimeStore,
      resolveFolderConnectionId: () => null,
      hasRuntimeOwnedPtyCandidate: () => false
    })

    expect(nonRuntimeController.tryGetHostId('repo-local::/w1')).toBe(LOCAL_EXECUTION_HOST_ID)
    expect(nonRuntimeController.tryGetHostId('repo-ssh::/w1')).toBe(SSH_BOX)

    const rotatedSession = makeSessionWithTab('repo-runtime::/w1')
    const runtimeHostIds: ExecutionHostId[] = [LOCAL_EXECUTION_HOST_ID, RUNTIME_OLD, RUNTIME_NEW]
    const runtimeStore = createTestRuntimeStore({
      getRepo: (id) => lookup.rowsFor(id)[0],
      getRepoRegistrations: (id) => lookup.rowsFor(id),
      getWorkspaceSession: (hostId) => (hostId === RUNTIME_OLD ? rotatedSession : emptySession),
      getWorkspaceSessionHostIds: (): ExecutionHostId[] => runtimeHostIds
    })
    const runtimeController = new RuntimeWorkspaceSessionController({
      getStore: () => runtimeStore,
      resolveFolderConnectionId: () => null,
      hasRuntimeOwnedPtyCandidate: () => false
    })

    expect(runtimeController.tryGetHostId('repo-runtime::/w1')).toBe(RUNTIME_OLD)
  })

  it('routes getHydrationTargets twin-repo lookups through getRepoRegistrations when available', () => {
    const repos: Repo[] = [
      makeRepo('repo-local', LOCAL_EXECUTION_HOST_ID),
      makeRepo('repo-twin', LOCAL_EXECUTION_HOST_ID),
      makeRepo('repo-twin', SSH_BOX, 'box')
    ]
    const lookup = createRepoRowExecutionHostLookup(repos)
    const localSession = makeSessionWithTab('repo-local::/w1')
    const sshSession = makeSessionWithTab('repo-twin::/w1')
    const hostIds: ExecutionHostId[] = [LOCAL_EXECUTION_HOST_ID, SSH_BOX]
    const queriedRegistrationRepoIds: string[] = []

    const storeWithRegistrations = createTestRuntimeStore({
      getRepos: () => repos,
      getRepo: (id) => lookup.rowsFor(id)[0],
      getRepoRegistrations: (id) => {
        queriedRegistrationRepoIds.push(id)
        return lookup.rowsFor(id)
      },
      getWorkspaceSession: (hostId) => (hostId === SSH_BOX ? sshSession : localSession),
      getWorkspaceSessionHostIds: (): ExecutionHostId[] => hostIds
    })
    const controller = new RuntimeWorkspaceSessionController({
      getStore: () => storeWithRegistrations,
      resolveFolderConnectionId: () => null,
      hasRuntimeOwnedPtyCandidate: () => false
    })

    const targets = controller.getHydrationTargets(true)
    expect(targets.get('repo-local::/w1')).toBe(localSession)
    expect(targets.get('repo-twin::/w1')).toBe(sshSession)
    expect(queriedRegistrationRepoIds).toEqual(['repo-twin'])

    // Stores without getRepoRegistrations still resolve twin worktrees via the fetched repos list.
    const fallbackStore = createTestRuntimeStore({
      getRepos: () => repos,
      getRepo: (id) => lookup.rowsFor(id)[0],
      getWorkspaceSession: (hostId) => (hostId === SSH_BOX ? sshSession : localSession),
      getWorkspaceSessionHostIds: (): ExecutionHostId[] => hostIds
    })
    const fallbackController = new RuntimeWorkspaceSessionController({
      getStore: () => fallbackStore,
      resolveFolderConnectionId: () => null,
      hasRuntimeOwnedPtyCandidate: () => false
    })

    const fallbackTargets = fallbackController.getHydrationTargets(true)
    expect(fallbackTargets.get('repo-local::/w1')).toBe(localSession)
    expect(fallbackTargets.get('repo-twin::/w1')).toBe(sshSession)
  })
})
