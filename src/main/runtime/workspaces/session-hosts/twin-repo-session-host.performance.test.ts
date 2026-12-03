// Perf contract (switchon census item 4): host-id routing was O(repos) per workspace lookup and
// rescanned cachedWorktrees and every saved partition on every call for twin repos (~384-738 ms/min
// at 1,900 workspaces). Repo lists must be indexed once per array identity, controller lookups must
// use keyed repo registrations without copying getRepos(), and twin answers must stay memoized per
// worktree until the session-host set, worktree listing, or a holding partition changes.

import { describe, expect, it, vi } from 'vitest'
import type * as ExecutionHost from '../../../../shared/execution-host/execution-host'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import { createRepoRowExecutionHostLookup } from '../../../../shared/execution-host/worktree-execution-host-resolution'
import { getDefaultWorkspaceSession } from '../../../../shared/orca-profiles/constants'
import type { Repo } from '../../../../shared/repository/repo-types'
import type * as ContestedPrimaryHost from '../../../../shared/workspace-session/workspace-session-contested-primary-host'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import type * as WorkspaceScope from '../../../../shared/workspace/identity/workspace-scope'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import { RuntimeWorkspaceSessionController } from './runtime-workspace-session-controller'
import { resolveTwinRepoSessionHostId, type CachedWorktreeHost } from './twin-repo-session-host'

const work = vi.hoisted(() => ({
  repoHostReads: 0,
  contestedHostBuilds: 0,
  worktreePartitionProbes: 0
}))

vi.mock('../../../../shared/workspace-layout/layout-owner-switch', () => ({
  ORCA_LAYOUT_OWNER_IS_MAIN: true
}))

vi.mock('../../../../shared/execution-host/execution-host', async (importOriginal) => {
  const actual = await importOriginal<typeof ExecutionHost>()
  return {
    ...actual,
    getRepoExecutionHostId: (...args: Parameters<typeof actual.getRepoExecutionHostId>) => {
      work.repoHostReads += 1
      return actual.getRepoExecutionHostId(...args)
    }
  }
})

vi.mock(
  '../../../../shared/workspace-session/workspace-session-contested-primary-host',
  async (importOriginal) => {
    const actual = await importOriginal<typeof ContestedPrimaryHost>()
    return {
      ...actual,
      contestedPartitionHosts: (...args: Parameters<typeof actual.contestedPartitionHosts>) => {
        work.contestedHostBuilds += 1
        return actual.contestedPartitionHosts(...args)
      }
    }
  }
)

vi.mock('../../../../shared/workspace/identity/workspace-scope', async (importOriginal) => {
  const actual = await importOriginal<typeof WorkspaceScope>()
  return {
    ...actual,
    worktreeWorkspaceKey: (...args: Parameters<typeof actual.worktreeWorkspaceKey>) => {
      work.worktreePartitionProbes += 1
      return actual.worktreeWorkspaceKey(...args)
    }
  }
})

const REPOS = 200
const WORKTREES = 1_900
const PASSES = 5
const SSH_BOX: ExecutionHostId = 'ssh:box'

function makeTab(worktreeId: string, idx: number) {
  return {
    id: `tab-${idx}`,
    ptyId: `pty-${idx}`,
    worktreeId,
    title: `Tab ${idx}`,
    customTitle: null,
    color: null,
    sortOrder: 0,
    createdAt: 1
  }
}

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

describe('twin-repo host-id routing performance contract', () => {
  it('avoids getRepos() copies and session-host scans on non-twin 1,900-workspace routing', () => {
    const repos = Array.from({ length: REPOS }, (_, i) =>
      makeRepo(`repo-${i}`, LOCAL_EXECUTION_HOST_ID)
    )
    const lookup = createRepoRowExecutionHostLookup(repos)
    const localSession = getDefaultWorkspaceSession()
    const worktreeIds: string[] = []
    for (let i = 0; i < WORKTREES; i++) {
      const wtId = `repo-${i % REPOS}::/wt/${i}`
      worktreeIds.push(wtId)
      localSession.tabsByWorktree[wtId] = [makeTab(wtId, i)]
    }
    const getRepos = vi.fn(() => [...repos])
    const localOnly: ExecutionHostId[] = [LOCAL_EXECUTION_HOST_ID]
    const getWorkspaceSessionHostIds = vi.fn((): ExecutionHostId[] => localOnly)
    const store = createTestRuntimeStore({
      getRepo: (id) => lookup.rowsFor(id)[0],
      getRepos,
      getRepoRegistrations: (id) => lookup.rowsFor(id),
      getWorkspaceSession: () => localSession,
      getWorkspaceSessionHostIds
    })
    const controller = new RuntimeWorkspaceSessionController({
      getStore: () => store,
      resolveFolderConnectionId: () => null,
      hasRuntimeOwnedPtyCandidate: () => false
    })

    work.contestedHostBuilds = 0
    for (let p = 0; p < PASSES; p++) {
      for (const wtId of worktreeIds) {
        expect(controller.tryGetHostId(wtId)).toBe(LOCAL_EXECUTION_HOST_ID)
      }
    }

    expect(getRepos).toHaveBeenCalledTimes(0)
    expect(getWorkspaceSessionHostIds).toHaveBeenCalledTimes(0)
    expect(work.contestedHostBuilds).toBe(0)
  })

  it('indexes a repo list once per identity across 1,900 x 5 resolveTwinRepoSessionHostId calls', () => {
    const repos = Array.from({ length: REPOS }, (_, i) =>
      makeRepo(`repo-${i}`, LOCAL_EXECUTION_HOST_ID)
    )
    const localSession = getDefaultWorkspaceSession()
    const localOnly: ExecutionHostId[] = [LOCAL_EXECUTION_HOST_ID]
    const store = {
      getWorkspaceSession: () => localSession,
      getWorkspaceSessionHostIds: (): ExecutionHostId[] => localOnly
    }

    work.repoHostReads = 0
    work.contestedHostBuilds = 0
    for (let p = 0; p < PASSES; p++) {
      for (let i = 0; i < WORKTREES; i++) {
        const repoId = `repo-${i % REPOS}`
        expect(
          resolveTwinRepoSessionHostId(store, repos, repoId, `${repoId}::/wt/${i}`, null)
        ).toBe(null)
      }
    }

    // One pass over the 200-repo list, never re-scanned on the remaining 9,499 lookups.
    expect(work.repoHostReads).toBe(REPOS)
    expect(work.contestedHostBuilds).toBe(0)
  })

  it('memoizes twin answers per worktree and only re-checks changed partitions on writes', () => {
    const repos = Array.from({ length: REPOS }, (_, i) => [
      makeRepo(`repo-${i}`, LOCAL_EXECUTION_HOST_ID),
      makeRepo(`repo-${i}`, SSH_BOX, 'box')
    ]).flat()
    let localSession: WorkspaceSessionState = getDefaultWorkspaceSession()
    const sshSession: WorkspaceSessionState = getDefaultWorkspaceSession()
    const worktreeIds: string[] = []
    const cachedWorktrees: CachedWorktreeHost[] = []
    for (let i = 0; i < WORKTREES; i++) {
      const wtId = `repo-${i % REPOS}::/wt/${i}`
      worktreeIds.push(wtId)
      const hostId = i % 2 === 0 ? LOCAL_EXECUTION_HOST_ID : SSH_BOX
      cachedWorktrees.push({ id: wtId, hostId })
      if (hostId === LOCAL_EXECUTION_HOST_ID) {
        localSession.tabsByWorktree[wtId] = [makeTab(wtId, i)]
      } else {
        sshSession.tabsByWorktree[wtId] = [makeTab(wtId, i)]
      }
    }
    const twoHosts: ExecutionHostId[] = [LOCAL_EXECUTION_HOST_ID, SSH_BOX]
    const store = {
      getWorkspaceSession: (hostId?: string | null) =>
        hostId === SSH_BOX ? sshSession : localSession,
      getWorkspaceSessionHostIds: (): ExecutionHostId[] => twoHosts
    }

    // Cold pass: probes each partition once per worktree (1,900 * 2 = 3,800).
    work.worktreePartitionProbes = 0
    work.contestedHostBuilds = 0
    for (let i = 0; i < WORKTREES; i++) {
      const wtId = worktreeIds[i]!
      const repoId = `repo-${i % REPOS}`
      const expected = i % 2 === 0 ? LOCAL_EXECUTION_HOST_ID : SSH_BOX
      expect(resolveTwinRepoSessionHostId(store, repos, repoId, wtId, cachedWorktrees)).toBe(
        expected
      )
    }
    expect(work.worktreePartitionProbes).toBe(WORKTREES * 2)
    expect(work.contestedHostBuilds).toBe(0)

    // Steady-state passes: zero partition probes.
    work.worktreePartitionProbes = 0
    for (let p = 0; p < PASSES - 1; p++) {
      for (let i = 0; i < WORKTREES; i++) {
        const wtId = worktreeIds[i]!
        const repoId = `repo-${i % REPOS}`
        const expected = i % 2 === 0 ? LOCAL_EXECUTION_HOST_ID : SSH_BOX
        expect(resolveTwinRepoSessionHostId(store, repos, repoId, wtId, cachedWorktrees)).toBe(
          expected
        )
      }
    }
    expect(work.worktreePartitionProbes).toBe(0)

    // Write only to local partition: only local is re-probed (1,900), ssh:box is skipped.
    localSession = {
      ...localSession,
      tabsByWorktree: {
        ...localSession.tabsByWorktree,
        [worktreeIds[0]!]: [makeTab(worktreeIds[0]!, 9999)]
      }
    }
    work.worktreePartitionProbes = 0
    for (let i = 0; i < WORKTREES; i++) {
      const wtId = worktreeIds[i]!
      const repoId = `repo-${i % REPOS}`
      const expected = i % 2 === 0 ? LOCAL_EXECUTION_HOST_ID : SSH_BOX
      expect(resolveTwinRepoSessionHostId(store, repos, repoId, wtId, cachedWorktrees)).toBe(
        expected
      )
    }
    expect(work.worktreePartitionProbes).toBe(WORKTREES)
  })
})
