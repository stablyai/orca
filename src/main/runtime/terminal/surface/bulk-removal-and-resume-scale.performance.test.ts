// Perf contract (scale-round2 cluster 1): bulk worktree delete (55 deletes), repo removal
// (249 worktrees > MAX_RELOADED_WORKSPACES), and concurrent agent-resume bursts stay incremental
// at Jinjing scale (3,925 worktrees, 366 repos, 8 partitions) with 0 whole-partition fallbacks,
// 0 structuredClone calls, and full-recompute oracle parity for every new fast path/index.

import { beforeEach, describe, expect, it } from 'vitest'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import {
  getDefaultSettings,
  getDefaultWorkspaceSession
} from '../../../../shared/orca-profiles/constants'
import {
  buildJinjingScaleProfile,
  JINJING_HOST_IDS
} from '../../../../shared/workspace-layout/jinjing-scale.test-fixture'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../shared/workspace-layout/layout-owner-switch'
import {
  readLayoutFallbackCounter,
  resetLayoutFallbackCounters
} from '../../../../shared/workspace-layout/layout-fallback-counters'
import {
  collectTerminalLeafOwners,
  findTerminalBindingConflict,
  isSameTerminal,
  isTerminalOwnerPartition,
  type TerminalSessionPartition
} from '../../../../shared/workspace-layout/terminal-topology/terminal-owner-invariants'
import { cachedSessionRefsForSession } from '../../../../shared/workspace-layout/persistence/workspace-layout-load-ties'
import { loadWorkspaceLayoutWithoutReport } from '../../../../shared/workspace-layout/persistence/workspace-layout-load'
import { noteSlicedSessionPatch } from '../../../../shared/workspace-layout/persistence/workspace-layout-session-refs-cache'
import {
  unkeptViewRecordEntries,
  type WindowViewRecord
} from '../../../../shared/workspace-layout/persistence/window-view-record'
import type { WorkspaceSessionPartitionId } from '../../../../shared/workspace-session/teammate-homes-session-partition'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import {
  removeRepoFromHostWorkspaceSessions,
  removeRepoFromWorkspaceSession
} from '../../../orca-profiles/project-transfer/profile-project-session-state'
import { WorkspaceSessionSaveBaseline } from '../../../persistence/loading-store/profile-writing/workspace-session-save-baseline'
import {
  bumpPtyBindingGeneration,
  ptyBindingGenerationOf,
  ptyBindingGenerationsForHost,
  ptyBindingGenerationVersion
} from '../../../persistence/loading-store/terminal-bindings/pty-binding-generations'
import {
  deleteOwnerKeyedSessionFields,
  type RemovedOwnerFileIds
} from '../../../persistence/restoring-sessions/session-owner-fields'
import {
  deleteScannedSessionFieldsForOwners,
  removeWorkspaceSessionOwners
} from '../../../persistence/restoring-sessions/session-owner-removal'
import {
  REMOVE_PROJECT_NON_SESSION_DOMAINS,
  WORKTREE_METADATA_PRUNE_DOMAINS
} from '../../../persistence/profile-save-domains'
import type { StateWriteOptions } from '../../../persistence/loading-store/profile-writing/write-scheduling'
import { reusedTerminalIdUnbinding } from '../../../persistence/loading-store/terminal-bindings/reused-terminal-id-unbind'
import { MobileSessionSnapshotsByWorktree } from '../../session-tabs/publication/mobile-session-snapshots-by-worktree'
import { WorkspaceViewReports } from '../../view-facts/workspace-view-reports'
import { twinRepoRouteListingToken } from '../../workspaces/session-hosts/twin-repo-session-host'
import {
  commitWorkspaceSessionEditOnStore,
  type SessionEditPorts
} from '../stop/commit-workspace-session-edit'
import { createMainRowExternalChangeReader, MainOwnedSessionRows } from './main-owned-session-rows'
import type { MainTerminalSurfacesHost } from './main-terminal-surfaces-host'
import { runtimeLayoutLoadContext } from './projected-layout-partition'
import { forgetSavedPartitionLayout } from './saved-partition-layout-cache'
import { TerminalSurfaceIndex } from './terminal-surface-index'
import { projectWholePartitionSurfaces } from './terminal-surface-whole-projection'
import { buildPartitionRoutes, resolveHomeHost } from './terminal-surface-routing'
import { WorkspaceLayoutStream } from './workspace-layout-stream'

function legacyRemoveWorkspaceSessionOwners(
  session: WorkspaceSessionState,
  ownerKeys: ReadonlySet<string>
): WorkspaceSessionState {
  const next = structuredClone(session)
  const removedTabIds = new Set<string>()
  const removedFileIds: RemovedOwnerFileIds = new Set()
  for (const ownerKey of ownerKeys) {
    deleteOwnerKeyedSessionFields(next, ownerKey, removedTabIds, {}, removedFileIds)
  }
  deleteScannedSessionFieldsForOwners(
    next,
    removedTabIds,
    (worktreeId) => ownerKeys.has(worktreeId),
    removedFileIds
  )
  return next
}

function legacyFindTerminalBindingConflict(
  binding: { tabId: string; leafId: string; ptyId: string; incarnationId?: string },
  hostId: WorkspaceSessionPartitionId,
  partitions: readonly TerminalSessionPartition[]
) {
  for (const partition of partitions) {
    if (!isTerminalOwnerPartition(partition.hostId)) {
      continue
    }
    for (const owner of collectTerminalLeafOwners(partition)) {
      if (owner.leafId === binding.leafId) {
        if (owner.tab.id !== binding.tabId) {
          const reason =
            partition.hostId === hostId ? 'leaf_in_other_tab' : 'leaf_in_other_tab_on_other_host'
          return { reason, owner }
        }
      } else if (isSameTerminal(owner, binding)) {
        return { reason: 'pty_bound_to_other_leaf', owner }
      }
    }
  }
  return null
}

describe.runIf(ORCA_LAYOUT_OWNER_IS_MAIN)(
  'Cluster 1 bulk removal and resume scale contract',
  () => {
    const profile = buildJinjingScaleProfile()

    beforeEach(() => {
      resetLayoutFallbackCounters()
    })

    it('matches legacy structuredClone oracle for owner and repo removal while preserving untouched references', () => {
      const localSession = profile.sessionsByHost.get(LOCAL_EXECUTION_HOST_ID)!
      const localWts = profile.worktreesByHost.get(LOCAL_EXECUTION_HOST_ID)!
      const removedSet = new Set(localWts.slice(0, 55))
      const survivingWt = localWts[60]!

      const actual = removeWorkspaceSessionOwners(localSession, removedSet)!
      const expected = legacyRemoveWorkspaceSessionOwners(localSession, removedSet)

      expect(actual).toEqual(expected)
      expect(actual.tabsByWorktree[survivingWt]).toBe(localSession.tabsByWorktree[survivingWt])
      expect(actual.unifiedTabs?.[survivingWt]).toBe(localSession.unifiedTabs?.[survivingWt])
      expect(actual.tabGroups?.[survivingWt]).toBe(localSession.tabGroups?.[survivingWt])

      // No-op removal returns the exact same session object reference.
      expect(removeWorkspaceSessionOwners(localSession, new Set(['no-such::/wt']))).toBe(
        localSession
      )

      // Baseline diff reuses unchanged containers (even under Vitest) and catches in-place edits loudly.
      const baseline = new WorkspaceSessionSaveBaseline()
      const seed = baseline.capture('workspaceSession', localSession, 'whole')
      baseline.acknowledge([seed.candidate])
      const diff = baseline.capture('workspaceSession', actual, 'patch')
      expect(diff.patch?.operations.length ?? 0).toBeGreaterThan(0)
      expect(diff.patch?.operations.length ?? 0).toBeLessThan(1_000)

      // Container reuse oracle: in-place root property edit, nested map key edit, and leaf edit all throw.
      const mutableClone = structuredClone(localSession)
      const reuseBaseline = new WorkspaceSessionSaveBaseline()
      const reuseSeed = reuseBaseline.capture('workspaceSession', mutableClone, 'whole')
      reuseBaseline.acknowledge([reuseSeed.candidate])
      expect(
        reuseBaseline.capture('workspaceSession', mutableClone, 'patch').patch?.operations
      ).toEqual([])
      mutableClone.activeWorktreeId = 'mutated-in-place'
      expect(() => reuseBaseline.capture('workspaceSession', mutableClone, 'patch')).toThrow(
        /edited in place/
      )
      mutableClone.activeWorktreeId = localSession.activeWorktreeId
      delete mutableClone.tabsByWorktree[survivingWt]
      expect(() => reuseBaseline.capture('workspaceSession', mutableClone, 'patch')).toThrow(
        /edited in place/
      )
      mutableClone.tabsByWorktree[survivingWt] = structuredClone(
        localSession.tabsByWorktree[survivingWt]!
      )
      const freshAfterFix = structuredClone(localSession)
      const leafBaseline = new WorkspaceSessionSaveBaseline()
      leafBaseline.acknowledge([
        leafBaseline.capture('workspaceSession', freshAfterFix, 'whole').candidate
      ])
      freshAfterFix.tabsByWorktree[survivingWt]![0]!.title = 'mutated-leaf-in-place'
      expect(() => leafBaseline.capture('workspaceSession', freshAfterFix, 'patch')).toThrow(
        /edited in place/
      )

      // Depth-3 remoteLayoutSnapshots also catches in-place mutation under container reuse.
      const remoteSnapshots: Record<
        string,
        { workspaces: Record<string, { tabs: { id: string; title: string }[] }> }
      > = {
        env1: { workspaces: { wt1: { tabs: [{ id: 't1', title: 'one' }] } } }
      }
      const remoteBaseline = new WorkspaceSessionSaveBaseline()
      remoteBaseline.acknowledge([
        remoteBaseline.capture('remoteLayoutSnapshots', remoteSnapshots, 'whole').candidate
      ])
      remoteSnapshots.env1!.workspaces.wt2 = { tabs: [{ id: 't2', title: 'two' }] }
      expect(() =>
        remoteBaseline.capture('remoteLayoutSnapshots', remoteSnapshots, 'patch')
      ).toThrow(/edited in place/)

      // Multi-host repo removal leaves untouched remote host partitions identical by reference.
      const hostSessions: Partial<Record<ExecutionHostId, WorkspaceSessionState>> = {}
      for (const hostId of JINJING_HOST_IDS) {
        if (hostId !== LOCAL_EXECUTION_HOST_ID) {
          hostSessions[hostId] = profile.sessionsByHost.get(hostId)!
        }
      }
      const localRepoId = profile.repos[0]!.id
      const afterHostRepoRemoval = removeRepoFromHostWorkspaceSessions(hostSessions, localRepoId)
      expect(afterHostRepoRemoval).toBe(hostSessions)

      const afterLocalRepoRemoval = removeRepoFromWorkspaceSession(localSession, localRepoId)
      expect(afterLocalRepoRemoval).not.toBe(localSession)
      expect(afterLocalRepoRemoval.tabsByWorktree[survivingWt]).toBe(
        localSession.tabsByWorktree[survivingWt]
      )
    })

    it('batches commitWorkspaceSessionEditOnStore and scopes writtenHostIds (never null wipe)', async () => {
      let session = profile.sessionsByHost.get(LOCAL_EXECUTION_HOST_ID)!
      const recordedOptions: ({ batchable?: boolean } | undefined)[] = []
      const recordedWrittenHosts: (readonly WorkspaceSessionPartitionId[] | undefined)[] = []

      const ports: SessionEditPorts = {
        read: () => session,
        writeFull: (next) => {
          session = next
        },
        writePatch: (patch) => {
          session = { ...session, ...patch }
        },
        runDurableMutation: async (mutate, options) => {
          recordedOptions.push(options)
          const result = mutate()
          recordedWrittenHosts.push(result.writtenHostIds)
          return result.value
        }
      }

      // 1. No-op edit returns writtenHostIds: [] and persist: false.
      await commitWorkspaceSessionEditOnStore(
        () => ports,
        LOCAL_EXECUTION_HOST_ID,
        () => null
      )
      // 2. Patchable edit passes batchable: true and writtenHostIds: [] (scoped delivery already sent).
      await commitWorkspaceSessionEditOnStore(
        () => ports,
        LOCAL_EXECUTION_HOST_ID,
        (current) => ({
          ...current,
          activeWorktreeId: 'repo-0::/wt-0'
        })
      )

      expect(recordedOptions).toEqual([{ batchable: true }, { batchable: true }])
      expect(recordedWrittenHosts).toEqual([[], []])
    })

    it('keeps bulk 55-worktree delete, 249-worktree repo removal, overlay bursts, and host reconnects at 0 fallbacks with independent oracles', () => {
      const sessions = new Map<WorkspaceSessionPartitionId, WorkspaceSessionState>(
        profile.sessionsByHost
      )
      const sessionListeners = new Set<
        (
          hostId: WorkspaceSessionPartitionId | null,
          workspaces?: ReadonlySet<string>,
          refs?: ReadonlySet<string>
        ) => void
      >()
      const opEndListeners = new Set<
        (hostIds: readonly WorkspaceSessionPartitionId[] | null) => void
      >()
      const stateListeners = new Set<
        (domains?: readonly string[], options?: StateWriteOptions) => void
      >()
      const repos = [...profile.repos]
      const cachedWorktrees = Object.values(profile.worktreesByRepo).flat()
      let hostIds: ExecutionHostId[] = [...profile.hostIds]
      const emptySession = getDefaultWorkspaceSession()
      // Real per-host generation runtime (exercises generationVersionsByHost directly).
      const genRuntime = { ptyBindingGenerations: new Map<string, number>() }

      const store = {
        getWorkspaceSession: (hostId: WorkspaceSessionPartitionId) =>
          sessions.get(hostId) ?? emptySession,
        getWorkspaceSessionHostIds: () => hostIds,
        getAllWorkspaceSessionPartitionIds: () => hostIds,
        getRepos: () => repos,
        getSettings: () => ({ ...getDefaultSettings('/tmp'), tabAutoGenerateTitle: false }),
        getPtyBindingGeneration: (hostId: WorkspaceSessionPartitionId, leafId: string) =>
          ptyBindingGenerationOf(genRuntime, hostId, leafId),
        getPtyBindingGenerations: (hostId: WorkspaceSessionPartitionId) =>
          ptyBindingGenerationsForHost(genRuntime, hostId),
        getPtyBindingGenerationVersion: (hostId?: WorkspaceSessionPartitionId) =>
          ptyBindingGenerationVersion(genRuntime, hostId),
        getHeldLayouts: () => undefined,
        onWorkspaceSessionWritten: (
          listener: (
            hostId: WorkspaceSessionPartitionId | null,
            workspaces?: ReadonlySet<string>,
            refs?: ReadonlySet<string>
          ) => void
        ) => {
          sessionListeners.add(listener)
          return () => sessionListeners.delete(listener)
        },
        onWorkspaceSessionOperationEnded: (
          listener: (hostIds: readonly WorkspaceSessionPartitionId[] | null) => void
        ) => {
          opEndListeners.add(listener)
          return () => opEndListeners.delete(listener)
        },
        onStateWritten: (
          listener: (domains?: readonly string[], options?: StateWriteOptions) => void
        ) => {
          stateListeners.add(listener)
          return () => stateListeners.delete(listener)
        }
      }

      const homeHostId = (key: string): ExecutionHostId | null =>
        profile.hostByWorktree.get(key) ?? null
      const routeListingToken = () => twinRepoRouteListingToken(store, cachedWorktrees)
      const makeRowsHost = (
        targetStream: WorkspaceLayoutStream,
        targetHeldRows: MobileSessionSnapshotsByWorktree,
        targetExternal?: ReturnType<typeof createMainRowExternalChangeReader>
      ): MainTerminalSurfacesHost => ({
        store: () => store,
        reads: () => targetStream,
        homeHostId,
        routeListingToken,
        registered: () => null,
        exited: () => false,
        paneStartFact: () => null,
        readyGraphPublisher: () => 1,
        publish: () => {},
        heldRows: () => targetHeldRows,
        replaceHeldRows: (worktreeId, next) => {
          targetHeldRows.set(worktreeId, next)
          return true
        },
        fenceRows: (rows) => rows,
        viewOf: (worktreeId) => viewReports.viewOf(worktreeId, true),
        publicationEpoch: () => 'epoch-1',
        worktreeInstanceId: () => undefined,
        runtimePageIds: () => new Set(),
        livePage: () => ({ title: '', url: '', isLoading: false, certificateFailure: null }),
        keepsRuntimePage: () => false,
        externalRowChanges: targetExternal
      })
      const stream = new WorkspaceLayoutStream({
        store: () => store,
        homeHostId,
        liveTitle: () => 'Terminal',
        routeListingToken,
        paneStartFact: () => null
      })
      const sub = stream.subscribe(() => {})
      const heldRows = new MobileSessionSnapshotsByWorktree()
      const viewReports = new WorkspaceViewReports()
      const externalRowChanges = createMainRowExternalChangeReader({
        store: () => store,
        viewReports,
        heldRows,
        hasHostWindow: () => true,
        rendererGeneration: () => 'gen-1'
      })
      const surfaceIndex = new TerminalSurfaceIndex({
        reads: () => stream,
        hostIds: () => hostIds,
        homeHostId,
        savedSession: (hostId) => sessions.get(hostId) ?? null,
        cacheOwner: () => store,
        onStateWritten: store.onStateWritten,
        routeListingToken,
        generatedTitlesEnabled: () => false,
        onChanged: () => {}
      })
      surfaceIndex.start()
      const sessionRows = new MainOwnedSessionRows(
        surfaceIndex,
        makeRowsHost(stream, heldRows, externalRowChanges)
      )

      const assertZeroFallbacks = (label: string) => {
        expect(readLayoutFallbackCounter('runtime_overlay.unindexed_scan'), label).toBe(0)
        expect(readLayoutFallbackCounter('saved_partition.whole_load'), label).toBe(0)
        expect(readLayoutFallbackCounter('projection.partition_whole_refresh'), label).toBe(0)
        expect(readLayoutFallbackCounter('projection.full_route'), label).toBe(0)
        expect(readLayoutFallbackCounter('shown_layouts.full_scan'), label).toBe(0)
        expect(readLayoutFallbackCounter('surface_index.routes_rebuild'), label).toBe(0)
        expect(readLayoutFallbackCounter('surface_index.full_shares_rebuild'), label).toBe(0)
        expect(readLayoutFallbackCounter('surface_index.whole_projection_fallback'), label).toBe(0)
        expect(readLayoutFallbackCounter('session_rows.full_refresh'), label).toBe(0)
        expect(readLayoutFallbackCounter('session_refs_cache.full_scan'), label).toBe(0)
      }

      const verifyIndependentOracles = (label: string, deletedWorktrees: Iterable<string>) => {
        const actualSurfaces = surfaceIndex.surfaces()
        // 1. Independent PartitionLoad + runtime overlay check via loadWorkspaceLayoutWithoutReport.
        const freshLoaded = hostIds.map((hostId) => {
          const session = sessions.get(hostId)
          return session
            ? loadWorkspaceLayoutWithoutReport(
                hostId,
                session,
                runtimeLayoutLoadContext(store, hostId)
              )
            : null
        })
        const freshRoutes = buildPartitionRoutes(freshLoaded, (key) =>
          resolveHomeHost(homeHostId, key)
        )
        const oracleSurfaces = projectWholePartitionSurfaces(
          hostIds,
          freshLoaded,
          freshRoutes,
          false
        )
        expect([...actualSurfaces.worktreeIds], `${label}: worktreeIds`).toEqual([
          ...oracleSurfaces.worktreeIds
        ])
        expect(actualSurfaces.tabs, `${label}: tabs`).toEqual(oracleSurfaces.tabs)
        expect(actualSurfaces.leaves, `${label}: leaves`).toEqual(oracleSurfaces.leaves)
        expect([...actualSurfaces.paneFacts], `${label}: paneFacts`).toEqual([
          ...oracleSurfaces.paneFacts
        ])

        // 2. Independent MainOwnedSessionRows full-recompute oracle + 0 ghost rows for deleted worktrees.
        for (const gone of deletedWorktrees) {
          expect(heldRows.get(gone)?.tabs ?? [], `${label}: ghost rows for ${gone}`).toEqual([])
        }
        const oracleCacheOwner = {}
        const oracleStore = {
          ...store,
          onWorkspaceSessionWritten: () => () => {},
          onWorkspaceSessionOperationEnded: () => () => {},
          onStateWritten: () => () => {}
        }
        const oracleStream = new WorkspaceLayoutStream({
          store: () => oracleStore,
          homeHostId,
          liveTitle: () => 'Terminal',
          routeListingToken,
          paneStartFact: () => null
        })
        const oracleHeldRows = new MobileSessionSnapshotsByWorktree()
        const oracleSurfaceIndex = new TerminalSurfaceIndex({
          reads: () => oracleStream,
          hostIds: () => hostIds,
          homeHostId,
          savedSession: (hostId) => sessions.get(hostId) ?? null,
          cacheOwner: () => oracleCacheOwner,
          routeListingToken,
          generatedTitlesEnabled: () => false,
          onChanged: () => {}
        })
        const oracleRows = new MainOwnedSessionRows(
          oracleSurfaceIndex,
          makeRowsHost(oracleStream, oracleHeldRows)
        )
        try {
          oracleRows.refresh(undefined, false)
          for (const wt of oracleSurfaces.worktreeIds) {
            const actualRow = heldRows.get(wt)
            const expectedRow = oracleHeldRows.get(wt)
            expect(actualRow?.tabs, `${label}: rows tabs for ${wt}`).toEqual(expectedRow?.tabs)
            expect(actualRow?.activeTabId, `${label}: activeTabId for ${wt}`).toBe(
              expectedRow?.activeTabId
            )
            expect(actualRow?.tabGroups, `${label}: tabGroups for ${wt}`).toEqual(
              expectedRow?.tabGroups
            )
          }
        } finally {
          forgetSavedPartitionLayout(oracleCacheOwner)
          // Reset counters incremented by the fresh oracle recompute so subsequent waves measure only the live path.
          resetLayoutFallbackCounters()
        }
      }

      try {
        // Warm up all 8 partitions, session-refs cache, and trigger a local binding generation (remote hosts remain undefined).
        surfaceIndex.surfaces()
        sessionRows.refresh(undefined, false)
        const localWts = profile.worktreesByHost.get(LOCAL_EXECUTION_HOST_ID)!
        const remoteHostId: ExecutionHostId = JINJING_HOST_IDS[1]!
        const otherRemoteHostId: ExecutionHostId = JINJING_HOST_IDS[2]!
        const remoteWts = profile.worktreesByHost.get(remoteHostId)!
        const localSession0 = sessions.get(LOCAL_EXECUTION_HOST_ID)!
        cachedSessionRefsForSession(localSession0, LOCAL_EXECUTION_HOST_ID)
        cachedSessionRefsForSession(sessions.get(remoteHostId)!, remoteHostId)
        const firstLeafId =
          localSession0.terminalLayoutsByTabId[localSession0.tabsByWorktree[localWts[0]!]![0]!.id]!
            .activeLeafId!
        bumpPtyBindingGeneration(genRuntime, LOCAL_EXECUTION_HOST_ID, firstLeafId)
        for (const listener of sessionListeners) {
          listener(LOCAL_EXECUTION_HOST_ID, new Set([localWts[0]!]))
        }
        for (const listener of opEndListeners) {
          listener([LOCAL_EXECUTION_HOST_ID])
        }
        surfaceIndex.surfaces()
        sessionRows.refresh(undefined, true)

        resetLayoutFallbackCounters()

        // Wave 1: Bulk 55-worktree deletion with interleaved targetOnly refreshes and metadata prune events.
        const bulkDeleted = localWts.slice(10, 65)
        for (const wt of bulkDeleted) {
          const before = sessions.get(LOCAL_EXECUTION_HOST_ID)!
          const ownerKeys = new Set([wt])
          const cached = cachedSessionRefsForSession(before, LOCAL_EXECUTION_HOST_ID)
          const refs = new Set<string>()
          for (const ref of cached?.refs.get(wt) ?? []) {
            refs.add(ref)
          }
          const after = removeWorkspaceSessionOwners(before, ownerKeys)!
          noteSlicedSessionPatch(before, after, [wt], refs.size > 0 ? [...refs] : undefined)
          sessions.set(LOCAL_EXECUTION_HOST_ID, after)
          for (const listener of sessionListeners) {
            listener(LOCAL_EXECUTION_HOST_ID, ownerKeys, refs.size > 0 ? refs : undefined)
          }
          for (const listener of opEndListeners) {
            listener([LOCAL_EXECUTION_HOST_ID])
          }
          for (const listener of stateListeners) {
            listener(WORKTREE_METADATA_PRUNE_DOMAINS, { removedWorktreeMetaIds: ownerKeys })
          }
          sessionRows.refresh([wt])
          surfaceIndex.surfaces()
          sessionRows.refresh(undefined, true)
        }
        assertZeroFallbacks('wave1-bulk-delete')
        verifyIndependentOracles('wave1-bulk-delete', bulkDeleted)

        // Wave 2: Repo removal deleting 249 worktrees in one batch (> MAX_RELOADED_WORKSPACES = 64).
        const repoBatch = new Set(localWts.slice(100, 349))
        {
          const before = sessions.get(LOCAL_EXECUTION_HOST_ID)!
          const cached = cachedSessionRefsForSession(before, LOCAL_EXECUTION_HOST_ID)
          const refs = new Set<string>()
          for (const wt of repoBatch) {
            for (const ref of cached?.refs.get(wt) ?? []) {
              refs.add(ref)
            }
          }
          const after = removeWorkspaceSessionOwners(before, repoBatch)!
          noteSlicedSessionPatch(
            before,
            after,
            [...repoBatch],
            refs.size > 0 ? [...refs] : undefined
          )
          sessions.set(LOCAL_EXECUTION_HOST_ID, after)
          for (const listener of sessionListeners) {
            listener(LOCAL_EXECUTION_HOST_ID, repoBatch, refs.size > 0 ? refs : undefined)
          }
          for (const listener of opEndListeners) {
            listener([LOCAL_EXECUTION_HOST_ID])
          }
          for (const listener of stateListeners) {
            listener(REMOVE_PROJECT_NON_SESSION_DOMAINS, {
              removedWorktreeMetaIds: repoBatch,
              preservesRoutingCatalog: true
            })
          }
          surfaceIndex.surfaces()
          sessionRows.refresh(undefined, true)
        }
        const allDeleted = [...bulkDeleted, ...repoBatch]
        assertZeroFallbacks('wave2-repo-removal')
        verifyIndependentOracles('wave2-repo-removal', allDeleted)

        // Wave 3: Burst of 20 unmaterialized local overlay updates + remote SSH host generation bump.
        const burstWts = localWts.slice(400, 420)
        const bumpedLocalLeaves: string[] = []
        for (const wt of burstWts) {
          const cur = sessions.get(LOCAL_EXECUTION_HOST_ID)!
          const tab = cur.tabsByWorktree[wt]?.[0]
          const leafId = tab ? cur.terminalLayoutsByTabId[tab.id]?.activeLeafId : null
          if (!leafId) {
            continue
          }
          bumpedLocalLeaves.push(leafId)
          bumpPtyBindingGeneration(genRuntime, LOCAL_EXECUTION_HOST_ID, leafId)
          for (const listener of sessionListeners) {
            listener(LOCAL_EXECUTION_HOST_ID, new Set([wt]))
          }
          for (const listener of opEndListeners) {
            listener([LOCAL_EXECUTION_HOST_ID])
          }
        }
        const remoteWt0 = remoteWts[0]!
        const remoteSession0 = sessions.get(remoteHostId)!
        const remoteTab0 = remoteSession0.tabsByWorktree[remoteWt0]![0]!
        const remoteLeaf0 = remoteSession0.terminalLayoutsByTabId[remoteTab0.id]!.activeLeafId!
        expect(ptyBindingGenerationVersion(genRuntime, remoteHostId)).toBe(0)
        bumpPtyBindingGeneration(genRuntime, remoteHostId, remoteLeaf0)
        expect(ptyBindingGenerationVersion(genRuntime, remoteHostId)).toBe(1)
        expect(ptyBindingGenerationVersion(genRuntime, otherRemoteHostId)).toBe(0)
        for (const listener of sessionListeners) {
          listener(remoteHostId, new Set([remoteWt0]))
        }
        for (const listener of opEndListeners) {
          listener([remoteHostId])
        }
        const wave3Surfaces = surfaceIndex.surfaces()
        sessionRows.refresh(undefined, true)

        // Verify 0 fallbacks on wave 3 (before intentional full-rebuild wave 4 reconnect).
        assertZeroFallbacks('wave3-local-and-remote-bumps')

        // Verify bumped ptyGeneration reached both local burst leaves and remote SSH leaf (via partition read and paneFacts).
        const localBurstLeaf0 = bumpedLocalLeaves[0]!
        const localBurstWt0 = burstWts[0]!
        const localBurstTab0 =
          sessions.get(LOCAL_EXECUTION_HOST_ID)!.tabsByWorktree[localBurstWt0]![0]!
        expect(
          stream.readPartition(LOCAL_EXECUTION_HOST_ID)?.layout.workspaces[localBurstWt0]?.leaves?.[
            localBurstLeaf0
          ]?.ptyGeneration
        ).toBe(1)
        expect(
          wave3Surfaces.paneFacts.get(`${localBurstTab0.id}::${localBurstLeaf0}`)?.binding
        ).toMatch(/#1$/)
        expect(
          stream.readPartition(remoteHostId)?.layout.workspaces[remoteWt0]?.leaves?.[remoteLeaf0]
            ?.ptyGeneration
        ).toBe(1)
        expect(wave3Surfaces.paneFacts.get(`${remoteTab0.id}::${remoteLeaf0}`)?.binding).toMatch(
          /#1$/
        )
        verifyIndependentOracles('wave3-local-and-remote-bumps', allDeleted)

        // Wave 4: Remote partition drop and reconnect (return) must stay in exact parity with fresh oracle.
        const savedRemoteSession = sessions.get(remoteHostId)!
        hostIds = hostIds.filter((id) => id !== remoteHostId)
        sessions.delete(remoteHostId)
        for (const listener of stateListeners) {
          listener(['sshTargets'])
        }
        surfaceIndex.surfaces()
        sessionRows.refresh(undefined, true)
        verifyIndependentOracles('wave4-remote-drop', [...allDeleted, ...remoteWts])

        hostIds = [...hostIds, remoteHostId]
        sessions.set(remoteHostId, savedRemoteSession)
        for (const listener of stateListeners) {
          listener(['sshTargets'])
        }
        surfaceIndex.surfaces()
        sessionRows.refresh(undefined, true)
        verifyIndependentOracles('wave4-remote-reconnect', allDeleted)
      } finally {
        surfaceIndex.stop()
        sub.unsubscribe()
        forgetSavedPartitionLayout(store)
      }
    })

    it('matches full-scan oracles for findTerminalBindingConflict and reusedTerminalIdUnbinding', () => {
      const localSession = profile.sessionsByHost.get(LOCAL_EXECUTION_HOST_ID)!
      const localWts = profile.worktreesByHost.get(LOCAL_EXECUTION_HOST_ID)!
      const firstTab = localSession.tabsByWorktree[localWts[0]!]![0]!
      const uuidLeaf = '00000000-0000-4000-8000-000000000001'
      const otherUuidLeaf = '00000000-0000-4000-8000-000000000002'
      const boundPtyId = 'pty-bound-oracle-1'
      const localWithUuid: WorkspaceSessionState = {
        ...localSession,
        terminalLayoutsByTabId: {
          ...localSession.terminalLayoutsByTabId,
          [firstTab.id]: {
            root: { type: 'leaf', leafId: uuidLeaf },
            activeLeafId: uuidLeaf,
            expandedLeafId: null,
            ptyIdsByLeafId: { [uuidLeaf]: boundPtyId }
          }
        },
        terminalPtyIncarnationsByPaneKey: {
          [`${firstTab.id}:${uuidLeaf}`]: 'inc-bound-1'
        }
      }
      const partitions: TerminalSessionPartition[] = JINJING_HOST_IDS.map((hostId) => ({
        hostId,
        session:
          hostId === LOCAL_EXECUTION_HOST_ID ? localWithUuid : profile.sessionsByHost.get(hostId)!
      }))

      // Warm the WeakMap fast index with two lookups on unchanged partitions.
      const cleanBinding = {
        tabId: firstTab.id,
        leafId: uuidLeaf,
        ptyId: 'pty-brand-new-999999',
        incarnationId: 'inc-new'
      }
      expect(
        findTerminalBindingConflict(cleanBinding, LOCAL_EXECUTION_HOST_ID, partitions)
      ).toEqual(
        legacyFindTerminalBindingConflict(cleanBinding, LOCAL_EXECUTION_HOST_ID, partitions)
      )
      expect(
        findTerminalBindingConflict(cleanBinding, LOCAL_EXECUTION_HOST_ID, partitions)
      ).toBeNull()

      // Conflict cases: leaf_in_other_tab, leaf_in_other_tab_on_other_host, and pty_bound_to_other_leaf.
      const leafConflictBinding = {
        tabId: 'other-tab-id',
        leafId: uuidLeaf,
        ptyId: 'pty-brand-new-888888',
        incarnationId: 'inc-other'
      }
      const leafConflict = findTerminalBindingConflict(
        leafConflictBinding,
        LOCAL_EXECUTION_HOST_ID,
        partitions
      )
      expect(leafConflict?.reason).toBe('leaf_in_other_tab')
      expect(leafConflict).toEqual(
        legacyFindTerminalBindingConflict(leafConflictBinding, LOCAL_EXECUTION_HOST_ID, partitions)
      )

      const crossHostConflict = findTerminalBindingConflict(
        leafConflictBinding,
        'ssh:host-1',
        partitions
      )
      expect(crossHostConflict?.reason).toBe('leaf_in_other_tab_on_other_host')
      expect(crossHostConflict).toEqual(
        legacyFindTerminalBindingConflict(leafConflictBinding, 'ssh:host-1', partitions)
      )

      const ptyConflictBinding = {
        tabId: 'other-tab-id',
        leafId: otherUuidLeaf,
        ptyId: boundPtyId,
        incarnationId: 'inc-bound-1'
      }
      const ptyConflict = findTerminalBindingConflict(
        ptyConflictBinding,
        LOCAL_EXECUTION_HOST_ID,
        partitions
      )
      expect(ptyConflict?.reason).toBe('pty_bound_to_other_leaf')
      expect(ptyConflict).toEqual(
        legacyFindTerminalBindingConflict(ptyConflictBinding, LOCAL_EXECUTION_HOST_ID, partitions)
      )

      // Reused terminal ID unbinding oracle check: unbinds stale incarnation and preserves untouched worktrees.
      const unbound = reusedTerminalIdUnbinding(localWithUuid, {
        ptyId: boundPtyId,
        incarnationId: 'inc-new',
        tabId: 'other-tab',
        leafId: otherUuidLeaf
      })
      expect(unbound).not.toBeNull()
      expect(unbound!.terminalLayoutsByTabId[firstTab.id]?.ptyIdsByLeafId).toEqual({})
      expect(
        unbound!.terminalPtyIncarnationsByPaneKey?.[`${firstTab.id}:${uuidLeaf}`]
      ).toBeUndefined()
      expect(unbound!.workspaces.has(localWts[0]!)).toBe(true)
    })

    it('scopes unkeptViewRecordEntries to only differing workspace and pane keys (never whole-partition poisoning)', () => {
      const localWts = profile.worktreesByHost.get(LOCAL_EXECUTION_HOST_ID)!
      const groups: NonNullable<WindowViewRecord['groups']> = {}
      const panes: NonNullable<WindowViewRecord['panes']> = {}
      for (let i = 0; i < localWts.length; i += 1) {
        const wt = localWts[i]!
        groups[wt] = { [`grp-${i}`]: { activeTabId: `tab-${i}` } }
        panes[`tab-${i}`] = { activeLeafId: `leaf-${i}`, expandedLeafId: null }
      }
      const sent: WindowViewRecord = { workspaces: [...localWts], groups, panes }
      const kept: WindowViewRecord = {
        workspaces: [...localWts],
        groups: { ...groups, [localWts[0]!]: { 'grp-0': { activeTabId: 'different-tab' } } },
        panes: { ...panes, 'tab-5': { activeLeafId: 'different-leaf', expandedLeafId: null } }
      }
      const unkept = unkeptViewRecordEntries(sent, kept)
      expect(unkept).toEqual({
        tabGroups: [localWts[0]!],
        terminalLayoutsByTabId: ['tab-5']
      })
    })
  }
)
