import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { WorktreeMeta } from '../../../../shared/worktree/meta-types'
import { canonicalWorktreeIdentity } from '../../../../shared/worktree/identity'
import { hostWorktreeTarget } from '../../../../shared/worktree/host-qualified-identity'
import {
  omitDefaultWorktreeMetaFields,
  omitDefaultWorktreeMetaFieldsInMap
} from '../../../../shared/worktree/metadata/meta-persisted-defaults'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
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
import {
  selectLocalWorktreeSessionOwnersForRepo,
  selectRemovableLocalWorktreeSessionOwners
} from '../../tracking-repos/missing-local-worktree-session-pruning'
import {
  captureNativeLocalWorktreeMetadataScanExpectation,
  type NativeLocalWorktreeMetadataScanExpectation
} from '../../tracking-repos/local-worktree-metadata-scan-expectation'
import { selectProbeableLocalWorktreeMetadataCandidates } from '../../tracking-repos/missing-local-worktree-metadata-pruning'
import {
  closeTestStores,
  createStore,
  makeRepo,
  readDataFile,
  testState
} from '../../persistence-test-harness'
import type { Store } from '../store'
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

  describe('real Store full-recompute parity across writers', () => {
    beforeEach(() => {
      testState.dir = mkdtempSync(join(tmpdir(), 'orca-worktree-meta-index-parity-'))
    })

    afterEach(async () => {
      await closeTestStores()
      rmSync(testState.dir, { recursive: true, force: true })
    })

    function normalizeScanExpectation(scan: NativeLocalWorktreeMetadataScanExpectation) {
      return [...scan.metadata]
        .sort((a, b) => a.worktreeId.localeCompare(b.worktreeId))
        .map((entry) => ({
          worktreeId: entry.worktreeId,
          legacyPresent: entry.expectedLegacy.expectedPresent,
          legacyHostId: entry.expectedLegacy.expectedHostId,
          legacyInstanceId: entry.expectedLegacy.expectedInstanceId,
          legacyMeta: entry.expectedLegacy.expectedMeta
            ? omitDefaultWorktreeMetaFields(entry.expectedLegacy.expectedMeta)
            : undefined,
          aliases: [...entry.expectedAliases]
            .sort((a, b) => a.alias.localeCompare(b.alias))
            .map((aliasEntry) => ({
              alias: aliasEntry.alias,
              identityKeys: [...aliasEntry.expectedIdentityKeys],
              rows: aliasEntry.expectedIdentityRows.map((row) => ({
                identityKey: row.identityKey,
                present: row.expectedPresent,
                hostId: row.expectedHostId,
                instanceId: row.expectedInstanceId,
                meta: row.expectedMeta ? omitDefaultWorktreeMetaFields(row.expectedMeta) : undefined
              }))
            }))
        }))
    }

    it('matches unindexed full scans after add, update, rename, adopt, host reconnect, remove, and prune', () => {
      const store = createStore()
      const repo1 = makeRepo({ id: 'repo-1', path: '/workspace/r1' })
      const repo2 = makeRepo({ id: 'repo-2', path: '/workspace/r2' })
      const repoRemote = makeRepo({
        id: 'repo-remote',
        path: '/srv/remote',
        connectionId: 'target-a',
        executionHostId: 'ssh:target-a'
      })
      store.addRepo(repo1)
      store.addRepo(repo2)
      store.addRepo(repoRemote)

      const hosts: readonly ExecutionHostId[] = ['local', 'ssh:target-a', 'ssh:target-b']
      const repoFilters: readonly (string | undefined)[] = [
        undefined,
        'repo-1',
        'repo-2',
        'repo-remote',
        'repo-missing'
      ]

      const assertMatchesFullScan = (targetStore: Store): void => {
        // Capture indexed live-store outputs before flushing so any stale in-memory index is caught.
        const indexedHostMeta = new Map<string, Record<string, WorktreeMeta>>()
        for (const host of hosts) {
          for (const repoId of repoFilters) {
            indexedHostMeta.set(
              `${host}|${repoId ?? '*'}`,
              omitDefaultWorktreeMetaFieldsInMap(
                targetStore.getAllWorktreeMetaForHost(host, repoId)
              )
            )
          }
        }
        const indexedScans = [repo1, repo2].map((repo) => {
          const scan = targetStore.captureNativeLocalWorktreeMetadataScanExpectation(repo)
          const probeable = targetStore
            .selectProbeableLocalWorktreeMetadataCandidates(scan)
            .map((entry) => entry.worktreeId)
            .sort()
          const removableOwners = targetStore
            .selectRemovableLocalWorktreeSessionOwnersForRepo(repo.id)
            .sort()
          return { repo, scan: normalizeScanExpectation(scan), probeable, removableOwners }
        })

        // Flush and read a fresh untracked state copy that always runs the unindexed full-scan paths.
        targetStore.flush()
        const untracked = readDataFile()

        for (const host of hosts) {
          for (const repoId of repoFilters) {
            expect(indexedHostMeta.get(`${host}|${repoId ?? '*'}`)).toEqual(
              getAllWorktreeMetaForHost({ state: untracked }, host, repoId)
            )
          }
        }
        for (const { repo, scan, probeable, removableOwners } of indexedScans) {
          const untrackedScan = captureNativeLocalWorktreeMetadataScanExpectation(untracked, repo)
          expect(scan).toEqual(normalizeScanExpectation(untrackedScan))
          expect(probeable).toEqual(
            selectProbeableLocalWorktreeMetadataCandidates(untracked, untrackedScan)
              .map((entry) => entry.worktreeId)
              .sort()
          )
          const untrackedSessionOwners = selectLocalWorktreeSessionOwnersForRepo(
            untracked.workspaceSession,
            repo.id
          )
          expect(removableOwners).toEqual(
            selectRemovableLocalWorktreeSessionOwners(
              untracked,
              repo.id,
              untrackedSessionOwners
            ).sort()
          )
        }
      }

      const wtRenameFrom = 'repo-1::/workspace/r1/wt-rename'
      const wtRenameTo = 'repo-1::/workspace/r1/wt-renamed'
      const wtAdopted = 'repo-1::/workspace/r1/wt-adopted'
      const wtPrunable = 'repo-1::/workspace/r1/wt-prunable'
      const wtArchived = 'repo-1::/workspace/r1/wt-archived'
      const wtTwin = 'repo-1::/workspace/r1/wt-twin'
      const wtSessionOnly = 'repo-1::/workspace/r1/wt-session-only'
      const wtRepo2 = 'repo-2::/workspace/r2/wt-keep'
      const wtRemoteFrom = 'repo-remote::/srv/remote/wt-a'
      const wtRemoteTo = 'repo-remote::/srv/remote/wt-a-renamed'

      // Seed session owners so protectedMetadataComparisonKeys distinguishes archived, remote-owned, and removable rows.
      store.setWorkspaceSession({
        ...getDefaultWorkspaceSession(),
        tabsByWorktree: {
          [wtArchived]: [],
          [wtSessionOnly]: [],
          [wtTwin]: []
        }
      })

      // Step 1: Add metadata across local, remote, twin, archived, and second repo.
      store.setWorktreeMeta(hostWorktreeTarget({ id: wtRenameFrom, hostId: 'local' }), {
        displayName: 'Rename source'
      })
      store.setWorktreeMeta(hostWorktreeTarget({ id: wtPrunable, hostId: 'local' }), {
        displayName: 'Prunable local'
      })
      store.setWorktreeMeta(hostWorktreeTarget({ id: wtArchived, hostId: 'local' }), {
        displayName: 'Archived local',
        isArchived: true
      })
      store.setWorktreeMeta(hostWorktreeTarget({ id: wtTwin, hostId: 'local' }), {
        displayName: 'Twin local'
      })
      store.setWorktreeMeta(hostWorktreeTarget({ id: wtTwin, hostId: 'ssh:target-a' }), {
        displayName: 'Twin remote'
      })
      store.setWorktreeMeta(hostWorktreeTarget({ id: wtRepo2, hostId: 'local' }), {
        displayName: 'Repo 2'
      })
      store.setWorktreeMeta(hostWorktreeTarget({ id: wtRemoteFrom, hostId: 'ssh:target-a' }), {
        displayName: 'Remote A'
      })
      assertMatchesFullScan(store)
      expect(store.selectRemovableLocalWorktreeSessionOwnersForRepo('repo-1')).toEqual([
        wtSessionOnly
      ])

      // Step 2: Update existing rows in place (preservesWorktreeMetaKeys path + archived flag flip).
      store.setWorktreeMeta(hostWorktreeTarget({ id: wtArchived, hostId: 'local' }), {
        isArchived: false,
        comment: 'unarchived'
      })
      store.setWorktreeMeta(hostWorktreeTarget({ id: wtRemoteFrom, hostId: 'ssh:target-a' }), {
        comment: 'updated remote'
      })
      assertMatchesFullScan(store)
      expect(store.selectRemovableLocalWorktreeSessionOwnersForRepo('repo-1').sort()).toEqual(
        [wtArchived, wtSessionOnly].sort()
      )

      // Step 3: Rename (migrateWorktreeIdentity) on local and remote hosts.
      store.migrateWorktreeIdentity(
        hostWorktreeTarget({ id: wtRenameFrom, hostId: 'local' }),
        wtRenameTo
      )
      store.migrateWorktreeIdentity(
        hostWorktreeTarget({ id: wtRemoteFrom, hostId: 'ssh:target-a' }),
        wtRemoteTo
      )
      assertMatchesFullScan(store)
      expect(store.getAllWorktreeMetaForHost('local', 'repo-1')).toHaveProperty(wtRenameTo)
      expect(store.getAllWorktreeMetaForHost('local', 'repo-1')).not.toHaveProperty(wtRenameFrom)
      expect(store.getAllWorktreeMetaForHost('ssh:target-a', 'repo-remote')).toHaveProperty(
        wtRemoteTo
      )

      // Step 4: Adopt (adoptWorktreeIdentity) replacing an empty scan stamp at destination.
      store.setWorktreeMeta(hostWorktreeTarget({ id: wtAdopted, hostId: 'local' }), {
        instanceId: 'scan-stamp-only'
      })
      expect(
        store.adoptWorktreeIdentity(
          hostWorktreeTarget({ id: wtRenameTo, hostId: 'local' }),
          wtAdopted
        )
      ).toBe(true)
      assertMatchesFullScan(store)
      expect(store.getAllWorktreeMetaForHost('local', 'repo-1')).toHaveProperty(wtAdopted)
      expect(store.getAllWorktreeMetaForHost('local', 'repo-1')).not.toHaveProperty(wtRenameTo)

      // Step 5: Host reconnect / SSH target re-adoption (reassignSshTargetId).
      store.reassignSshTargetId('target-a', 'target-b')
      assertMatchesFullScan(store)
      expect(store.getAllWorktreeMetaForHost('ssh:target-a')).toEqual({})
      expect(store.getAllWorktreeMetaForHost('ssh:target-b', 'repo-remote')).toHaveProperty(
        wtRemoteTo
      )
      expect(store.getAllWorktreeMetaForHost('ssh:target-b', 'repo-1')).toHaveProperty(wtTwin)

      // Step 6: Remove metadata (local row and remote twin row while local twin survives).
      store.removeWorktreeMeta(hostWorktreeTarget({ id: wtAdopted, hostId: 'local' }))
      store.removeWorktreeMeta(hostWorktreeTarget({ id: wtTwin, hostId: 'ssh:target-b' }))
      assertMatchesFullScan(store)
      expect(store.getAllWorktreeMetaForHost('local', 'repo-1')).not.toHaveProperty(wtAdopted)
      expect(store.getAllWorktreeMetaForHost('local', 'repo-1')).toHaveProperty(wtTwin)
      expect(store.getAllWorktreeMetaForHost('ssh:target-b', 'repo-1')).toEqual({})

      // Step 7: Prune sessionless missing local metadata and missing session-only owners.
      const scanBeforePrune = store.captureNativeLocalWorktreeMetadataScanExpectation(repo1)
      const probeable = store.selectProbeableLocalWorktreeMetadataCandidates(scanBeforePrune)
      expect(probeable.map((entry) => entry.worktreeId)).toEqual([wtPrunable])
      const prunedMeta = store.pruneSessionlessMissingLocalWorktreeMetadataForRepo(
        scanBeforePrune,
        probeable
      )
      expect(prunedMeta).toEqual([wtPrunable])
      assertMatchesFullScan(store)

      const scanBeforeSessionPrune = store.captureNativeLocalWorktreeMetadataScanExpectation(repo1)
      const prunedSessions = store.pruneMissingLocalWorktreeSessionsForRepo(
        scanBeforeSessionPrune,
        [wtSessionOnly]
      )
      expect(prunedSessions).toEqual([wtSessionOnly])
      assertMatchesFullScan(store)
    })
  })
})
