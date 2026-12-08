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

      // Baseline diff stays proportional to the 55 removed worktrees rather than the full 3,925-worktree partition.
      const baseline = new WorkspaceSessionSaveBaseline()
      const seed = baseline.capture('workspaceSession', localSession, 'whole')
      baseline.acknowledge([seed.candidate])
      const diff = baseline.capture('workspaceSession', actual, 'patch')
      expect(diff.patch?.operations.length ?? 0).toBeGreaterThan(0)
      expect(diff.patch?.operations.length ?? 0).toBeLessThan(1_000)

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

    it('keeps bulk 55-worktree delete, 249-worktree repo removal, and unmaterialized overlay bursts at 0 fallbacks with oracle parity', () => {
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
      const hostIds: ExecutionHostId[] = [...profile.hostIds]
      const emptySession = getDefaultWorkspaceSession()

      // Per-host generation map: remote hosts return undefined (untouched), while local has a bumped generation.
      const hostGenerations = new Map<WorkspaceSessionPartitionId, Map<string, number>>()
      const hostGenerationVersions = new Map<WorkspaceSessionPartitionId, number>()
      let globalGenerationVersion = 0

      const bumpLocalGeneration = (leafId: string) => {
        let map = hostGenerations.get(LOCAL_EXECUTION_HOST_ID)
        if (!map) {
          map = new Map()
          hostGenerations.set(LOCAL_EXECUTION_HOST_ID, map)
        }
        map.set(leafId, (map.get(leafId) ?? 0) + 1)
        globalGenerationVersion += 1
        hostGenerationVersions.set(
          LOCAL_EXECUTION_HOST_ID,
          (hostGenerationVersions.get(LOCAL_EXECUTION_HOST_ID) ?? 0) + 1
        )
      }

      const store = {
        getWorkspaceSession: (hostId: WorkspaceSessionPartitionId) =>
          sessions.get(hostId) ?? emptySession,
        getWorkspaceSessionHostIds: () => hostIds,
        getAllWorkspaceSessionPartitionIds: () => hostIds,
        getRepos: () => repos,
        getSettings: () => ({ ...getDefaultSettings('/tmp'), tabAutoGenerateTitle: false }),
        getPtyBindingGeneration: (hostId: WorkspaceSessionPartitionId, leafId: string) =>
          hostGenerations.get(hostId)?.get(leafId),
        getPtyBindingGenerations: (hostId: WorkspaceSessionPartitionId) =>
          hostGenerations.get(hostId),
        getPtyBindingGenerationVersion: (hostId?: WorkspaceSessionPartitionId) =>
          hostId === undefined
            ? globalGenerationVersion
            : (hostGenerationVersions.get(hostId) ?? 0),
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
      const host: MainTerminalSurfacesHost = {
        store: () => store,
        reads: () => stream,
        homeHostId,
        routeListingToken,
        registered: () => null,
        exited: () => false,
        paneStartFact: () => null,
        readyGraphPublisher: () => 1,
        publish: () => {},
        heldRows: () => heldRows,
        replaceHeldRows: (worktreeId, next) => {
          heldRows.set(worktreeId, next)
          return true
        },
        fenceRows: (rows) => rows,
        viewOf: (worktreeId) => viewReports.viewOf(worktreeId, true),
        publicationEpoch: () => 'epoch-1',
        worktreeInstanceId: () => undefined,
        runtimePageIds: () => new Set(),
        livePage: () => ({ title: '', url: '', isLoading: false, certificateFailure: null }),
        keepsRuntimePage: () => false,
        externalRowChanges
      }
      const sessionRows = new MainOwnedSessionRows(surfaceIndex, host)

      try {
        // Warm up all 8 partitions, session-refs cache, and trigger a local binding generation (remote hosts remain undefined).
        surfaceIndex.surfaces()
        sessionRows.refresh(undefined, false)
        const localWts = profile.worktreesByHost.get(LOCAL_EXECUTION_HOST_ID)!
        const localSession0 = sessions.get(LOCAL_EXECUTION_HOST_ID)!
        cachedSessionRefsForSession(localSession0, LOCAL_EXECUTION_HOST_ID)
        const firstLeafId =
          localSession0.terminalLayoutsByTabId[localSession0.tabsByWorktree[localWts[0]!]![0]!.id]!
            .activeLeafId!
        bumpLocalGeneration(firstLeafId)
        for (const listener of sessionListeners) {
          listener(LOCAL_EXECUTION_HOST_ID, new Set([localWts[0]!]))
        }
        for (const listener of opEndListeners) {
          listener([LOCAL_EXECUTION_HOST_ID])
        }
        surfaceIndex.surfaces()
        sessionRows.refresh(undefined, true)

        resetLayoutFallbackCounters()

        // 1. Bulk 55-worktree deletion with interleaved targetOnly refreshes and metadata prune events.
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
          // Interleave a targetOnly refresh (as terminalChanged([wt]) does during teardown).
          sessionRows.refresh([wt])
          surfaceIndex.surfaces()
          sessionRows.refresh(undefined, true)
        }

        // 2. Repo removal deleting 249 worktrees in one batch (> MAX_RELOADED_WORKSPACES = 64).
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

        // 3. Burst of 20 unmaterialized overlay updates (binding generation bumps before surfaces() reads .loaded).
        const burstWts = localWts.slice(400, 420)
        for (const wt of burstWts) {
          const cur = sessions.get(LOCAL_EXECUTION_HOST_ID)!
          const tab = cur.tabsByWorktree[wt]?.[0]
          const leafId = tab ? cur.terminalLayoutsByTabId[tab.id]?.activeLeafId : null
          if (!leafId) {
            continue
          }
          bumpLocalGeneration(leafId)
          for (const listener of sessionListeners) {
            listener(LOCAL_EXECUTION_HOST_ID, new Set([wt]))
          }
          for (const listener of opEndListeners) {
            listener([LOCAL_EXECUTION_HOST_ID])
          }
        }
        const finalSurfaces = surfaceIndex.surfaces()
        sessionRows.refresh(undefined, true)

        expect(readLayoutFallbackCounter('runtime_overlay.unindexed_scan')).toBe(0)
        expect(readLayoutFallbackCounter('saved_partition.whole_load')).toBe(0)
        expect(readLayoutFallbackCounter('projection.partition_whole_refresh')).toBe(0)
        expect(readLayoutFallbackCounter('projection.full_route')).toBe(0)
        expect(readLayoutFallbackCounter('shown_layouts.full_scan')).toBe(0)
        expect(readLayoutFallbackCounter('surface_index.routes_rebuild')).toBe(0)
        expect(readLayoutFallbackCounter('surface_index.full_shares_rebuild')).toBe(0)
        expect(readLayoutFallbackCounter('surface_index.whole_projection_fallback')).toBe(0)
        expect(readLayoutFallbackCounter('session_rows.full_refresh')).toBe(0)
        expect(readLayoutFallbackCounter('session_refs_cache.full_scan')).toBe(0)

        // Full-recompute oracle check on TerminalSurfaceIndex after all 3 waves.
        const loaded = hostIds.map((hostId) => stream.readPartition(hostId))
        const freshRoutes = buildPartitionRoutes(loaded, (key) => resolveHomeHost(homeHostId, key))
        const oracle = projectWholePartitionSurfaces(hostIds, loaded, freshRoutes, false)
        expect([...finalSurfaces.worktreeIds]).toEqual([...oracle.worktreeIds])
        expect(finalSurfaces.tabs).toEqual(oracle.tabs)
        expect(finalSurfaces.leaves).toEqual(oracle.leaves)
        expect([...finalSurfaces.paneFacts]).toEqual([...oracle.paneFacts])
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
