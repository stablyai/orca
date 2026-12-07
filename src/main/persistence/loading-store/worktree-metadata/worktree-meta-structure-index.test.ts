import { describe, expect, it, vi } from 'vitest'
import type { WorktreeMeta } from '../../../../shared/worktree/meta-types'
import { canonicalWorktreeIdentity } from '../../../../shared/worktree/identity'
import {
  getIndexedFolderWorkspaceInstanceIds,
  invalidateWorktreeIdentityAliasesIndex,
  invalidateWorktreeMetaStructureIndex,
  trackIndexedWorktreeIdentityAliasesRecord,
  trackIndexedWorktreeMetaRecord
} from './worktree-meta-structure-index'
import { getAllWorktreeMetaForHost } from './worktree-host-meta-projection'
import { getDefaultWorkspaceSession } from '../../../../shared/orca-profiles/constants'
import { collectPersistedSessionWorktreeOwners } from '../../restoring-sessions/session-worktree-ownership'
import { selectLocalWorktreeSessionOwnersForRepo } from '../../tracking-repos/missing-local-worktree-session-pruning'
import { buildRuntimeWorktreePsSummaries } from '../../../runtime/workspaces/process-listing/runtime-worktree-ps-summaries'
import { createRuntimeWorktreePsSummaryLookup } from '../../../runtime/workspaces/process-listing/runtime-worktree-summary-paths'
import type { RuntimeStore } from '../../../runtime/construction/runtime-store-contract'
import type { ResolvedWorktree } from '../../../runtime/workspaces/catalog/runtime-worktree-path-identity'

const baseMeta: WorktreeMeta = {
  displayName: 'ws',
  comment: '',
  linkedIssue: null,
  linkedPR: null,
  linkedLinearIssue: null,
  isArchived: false,
  isUnread: false,
  isPinned: false,
  sortOrder: 0,
  lastActivityAt: 1
}

describe('worktree-meta-structure-index and catalog fast paths', () => {
  it('indexes every separator occurrence so folder roots containing ::workspace: keep their instances', () => {
    const worktreeMeta: Record<string, WorktreeMeta> = {
      'repo-1::/tmp/a::workspace:b::workspace:inst-1': baseMeta,
      'repo-1::/tmp/plain::workspace:inst-2': baseMeta
    }
    expect(getIndexedFolderWorkspaceInstanceIds(worktreeMeta, 'repo-1::/tmp/plain')).toBeNull()

    trackIndexedWorktreeMetaRecord(worktreeMeta)
    expect(
      getIndexedFolderWorkspaceInstanceIds(worktreeMeta, 'repo-1::/tmp/a::workspace:b')
    ).toEqual(['repo-1::/tmp/a::workspace:b::workspace:inst-1'])
    expect(getIndexedFolderWorkspaceInstanceIds(worktreeMeta, 'repo-1::/tmp/plain')).toEqual([
      'repo-1::/tmp/plain::workspace:inst-2'
    ])

    worktreeMeta['repo-1::/tmp/plain::workspace:inst-3'] = baseMeta
    invalidateWorktreeMetaStructureIndex(worktreeMeta)
    expect(getIndexedFolderWorkspaceInstanceIds(worktreeMeta, 'repo-1::/tmp/plain')).toEqual([
      'repo-1::/tmp/plain::workspace:inst-2',
      'repo-1::/tmp/plain::workspace:inst-3'
    ])
  })

  it('matches encodeURIComponent across ASCII and non-ASCII worktree identities', () => {
    const cases = [
      {
        worktreeId: 'r::/a',
        executionHostId: 'local',
        instanceId: '550e8400-e29b-41d4-a716-446655440000'
      },
      {
        worktreeId: 'r::/b',
        executionHostId: 'ssh:host-1.example_2~a',
        instanceId: 'id with spaces/日本語'
      }
    ] as const
    for (const ref of cases) {
      expect(canonicalWorktreeIdentity(ref)).toBe(
        `wt2:${encodeURIComponent(ref.executionHostId)}:${encodeURIComponent(ref.instanceId)}`
      )
    }
  })

  it('skips full-host metadata cloning and bot lineage graph in ps summaries, and defers pathIndex until miss', () => {
    const getAllWorktreeMetaForHost = vi.fn(() => ({}))
    const peekWorktreeMetaForHost = vi.fn(() => baseMeta)
    const getAllWorkspaceLineage = vi.fn(() => ({}))
    const partialStore = {
      getRepos: () => [{ id: 'r1', path: '/tmp/r1', displayName: 'r1', kind: 'git' }],
      getBots: () => [],
      getFolderWorkspaces: () => [],
      getProjectGroups: () => [],
      getGitHubCache: () => ({ pr: {}, issues: {} }),
      getAllWorktreeMeta: () => ({}),
      getAllWorktreeMetaForHost,
      peekWorktreeMetaForHost,
      getAllWorkspaceLineage,
      getAllCrossStoreWorkspaceLineage: () => ({})
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fixture implements all RuntimeStore methods read by buildRuntimeWorktreePsSummaries
    const store = partialStore as unknown as RuntimeStore

    const resolved: ResolvedWorktree[] = [
      {
        id: 'r1::/tmp/r1',
        repoId: 'r1',
        hostId: 'local',
        path: '/tmp/r1',
        head: 'abc',
        branch: 'refs/heads/main',
        isBare: false,
        isMainWorktree: true,
        displayName: 'r1',
        displayNameMode: 'automatic',
        comment: '',
        linkedIssue: null,
        linkedPR: null,
        linkedLinearIssue: null,
        linkedLinearIssueWorkspaceId: null,
        linkedLinearIssueOrganizationUrlKey: null,
        isArchived: false,
        isUnread: false,
        isPinned: false,
        sortOrder: 0,
        lastActivityAt: 1,
        workspaceStatus: 'backlog',
        parentWorktreeId: null,
        childWorktreeIds: [],
        lineage: null,
        git: {
          path: '/tmp/r1',
          head: 'abc',
          branch: 'refs/heads/main',
          isBare: false,
          isMainWorktree: true
        }
      }
    ]

    const summaries = buildRuntimeWorktreePsSummaries({
      store,
      resolvedWorktrees: resolved,
      platformByRepoId: new Map([['r1', 'linux']])
    })
    expect(summaries.size).toBe(1)
    expect(getAllWorktreeMetaForHost).not.toHaveBeenCalled()
    expect(peekWorktreeMetaForHost).toHaveBeenCalledTimes(1)

    const buildPathIndex = vi.fn(() => ({
      platformByRepoId: new Map<string, NodeJS.Platform>([['r1', 'linux']]),
      posixAbsolute: new Map(),
      posixRelative: new Map(),
      windows: new Map(),
      windowsAbsolute: new Map()
    }))
    const lookup = createRuntimeWorktreePsSummaryLookup(summaries, buildPathIndex)
    expect(lookup('r1::/tmp/r1', 'local')?.worktreeId).toBe('r1::/tmp/r1')
    expect(buildPathIndex).not.toHaveBeenCalled()
    lookup('r1::/tmp/missing', 'local')
    expect(buildPathIndex).toHaveBeenCalledTimes(1)
  })

  it('matches unindexed getAllWorktreeMetaForHost across hosts, repo filters, exact repo keys, and alias invalidation', () => {
    const localMeta: WorktreeMeta = { ...baseMeta, displayName: 'local-wt', hostId: 'local' }
    const remoteMeta: WorktreeMeta = { ...baseMeta, displayName: 'remote-wt', hostId: 'ssh:box-1' }
    const exactRepoMeta: WorktreeMeta = { ...baseMeta, displayName: 'exact-repo', hostId: 'local' }
    const makeState = (): {
      worktreeMeta: Record<string, WorktreeMeta>
      worktreeMetaByIdentity: Record<string, WorktreeMeta>
      worktreeIdentityAliases: Record<string, string[]>
    } => ({
      worktreeMeta: {
        'repo-a::/tmp/a': localMeta,
        'repo-a': exactRepoMeta,
        'repo-b::/tmp/b': localMeta,
        'repo-a::/remote/a': remoteMeta
      },
      worktreeMetaByIdentity: {
        'id-local': localMeta,
        'id-remote': remoteMeta,
        'id-remote-2': { ...remoteMeta, displayName: 'remote-wt-2' }
      },
      worktreeIdentityAliases: {
        'local|repo-a::/tmp/a': ['id-local'],
        'ssh:box-1|repo-a::/remote/a': ['id-remote'],
        'ssh:box-1|repo-b::/remote/b': ['id-remote-2']
      }
    })

    const untracked = makeState()
    const tracked = makeState()
    trackIndexedWorktreeMetaRecord(tracked.worktreeMeta)
    trackIndexedWorktreeIdentityAliasesRecord(tracked.worktreeIdentityAliases)

    for (const host of ['local', 'ssh:box-1'] as const) {
      for (const repoId of [undefined, 'repo-a', 'repo-b', 'repo-missing']) {
        expect(getAllWorktreeMetaForHost({ state: tracked }, host, repoId)).toEqual(
          getAllWorktreeMetaForHost({ state: untracked }, host, repoId)
        )
      }
    }

    // Mutate both worktreeMeta and worktreeIdentityAliases and invalidate indexes.
    const addedRemote: WorktreeMeta = { ...remoteMeta, displayName: 'added-remote' }
    for (const s of [untracked, tracked]) {
      s.worktreeMeta['repo-a::/tmp/new'] = localMeta
      s.worktreeMetaByIdentity['id-added'] = addedRemote
      s.worktreeIdentityAliases['ssh:box-1|repo-a::/remote/added'] = ['id-added']
    }
    invalidateWorktreeMetaStructureIndex(tracked.worktreeMeta)
    invalidateWorktreeIdentityAliasesIndex(tracked.worktreeIdentityAliases)

    expect(getAllWorktreeMetaForHost({ state: tracked }, 'local', 'repo-a')).toEqual(
      getAllWorktreeMetaForHost({ state: untracked }, 'local', 'repo-a')
    )
    expect(getAllWorktreeMetaForHost({ state: tracked }, 'ssh:box-1', 'repo-a')).toEqual(
      getAllWorktreeMetaForHost({ state: untracked }, 'ssh:box-1', 'repo-a')
    )
    expect(getAllWorktreeMetaForHost({ state: tracked }, 'ssh:box-1', 'repo-a')).toHaveProperty(
      'repo-a::/remote/added'
    )
  })

  it('indexes session worktree owners across platforms and repos identically to direct field scans', () => {
    const localSession = {
      ...getDefaultWorkspaceSession(),
      activeWorktreeId: 'repo-1::/Users/Dev/\u30a2\u30d7\u30ea',
      tabsByWorktree: {
        'ssh:box-1|repo-1::/remote/ignored-tabs': []
      },
      unifiedTabs: {
        'worktree:repo-2::/tmp/wt-b': []
      },
      lastVisitedAtByWorktreeId: {
        'local|repo-1::/Users/Dev/WtC': 123,
        'ssh:box-1|repo-1::/remote/recency': 456
      }
    }
    const remoteSession = {
      ...getDefaultWorkspaceSession(),
      tabsByWorktree: {
        'repo-3::C:\\Work\\Proj': []
      }
    }
    const state = {
      workspaceSession: localSession,
      workspaceSessionsByHostId: { 'ssh:box-1': remoteSession }
    }

    expect(
      [
        ...collectPersistedSessionWorktreeOwners(
          state,
          new Set([
            'repo-1::/Users/Dev/\u30a2\u30d5\u309a\u30ea',
            'repo-2::/tmp/wt-b',
            'repo-1::/tmp/missing'
          ]),
          'darwin'
        )
      ].sort()
    ).toEqual(['repo-1::/Users/Dev/\u30a2\u30d5\u309a\u30ea', 'repo-2::/tmp/wt-b'])

    expect([
      ...collectPersistedSessionWorktreeOwners(state, new Set(['repo-3::c:/work/proj']), 'win32')
    ]).toEqual(['repo-3::c:/work/proj'])

    expect(
      selectLocalWorktreeSessionOwnersForRepo(localSession, 'repo-1', 'darwin').sort()
    ).toEqual(['repo-1::/Users/Dev/WtC', 'repo-1::/remote/recency'])
    expect(selectLocalWorktreeSessionOwnersForRepo(localSession, 'repo-2', 'darwin')).toEqual([
      'repo-2::/tmp/wt-b'
    ])
    expect(selectLocalWorktreeSessionOwnersForRepo(localSession, 'repo-none', 'darwin')).toEqual([])
  })
})
