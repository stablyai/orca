// Scale contract (R2; guards #59764, #59747, #59787): at Jinjing's scale (3,925 worktrees,
// 366 repos, 8 partitions, 1,850 leaves), every derived-map fallback-to-whole counter stays 0
// on incremental common flows and fires a bounded count on legitimate fallback triggers.

import { beforeEach, describe, expect, it } from 'vitest'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import {
  getDefaultSettings,
  getDefaultWorkspaceSession
} from '../../../../shared/orca-profiles/constants'
import type { WorkspaceSessionPartitionId } from '../../../../shared/workspace-session/teammate-homes-session-partition'
import {
  buildJinjingScaleProfile,
  JINJING_SCALE,
  type JinjingScaleProfile
} from '../../../../shared/workspace-layout/jinjing-scale.test-fixture'
import {
  readLayoutFallbackCounter,
  resetLayoutFallbackCounters
} from '../../../../shared/workspace-layout/layout-fallback-counters'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../shared/workspace-layout/layout-owner-switch'
import type { LayoutCommand } from '../../../../shared/workspace-layout/workspace-layout-command-types'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import type { RuntimeSyncWindowGraph } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { applyCommandToSession } from '../../../persistence/terminal-topology/pane-admission/terminal-pane-admission'
import { buildSyncedLeafRecord } from '../../session-graph/sync-leaf-record'
import { MobileSessionSnapshotsByWorktree } from '../../session-tabs/publication/mobile-session-snapshots-by-worktree'
import { WorkspaceViewReports } from '../../view-facts/workspace-view-reports'
import { twinRepoRouteListingToken } from '../../workspaces/session-hosts/twin-repo-session-host'
import { TerminalIdentitySource } from '../identity/terminal-identity-source'
import { OrcaRuntimeService } from '../../orca-runtime'
import { runtimeLeafKey } from '../records/runtime-leaf-record-projection'
import { createMainRowExternalChangeReader, MainOwnedSessionRows } from './main-owned-session-rows'
import { composeMainTerminalSurfaces } from './main-terminal-surface-compose'
import type { MainTerminalSurfacesHost } from './main-terminal-surfaces-host'
import { readUnwatchedOverlaidPartition } from './projected-partition-refresh'
import { forgetSavedPartitionLayout, readSavedPartition } from './saved-partition-layout-cache'
import { shownLayouts, updateShownLayouts } from './shown-workspace-layouts'
import { TerminalSurfaceIndex } from './terminal-surface-index'
import { createWindowDraftSync, DraftWriteWindowTracker } from './window-layout-editor-drafts'
import { createPartitionOverlay } from './workspace-layout-runtime-overlay'
import { WorkspaceLayoutStream } from './workspace-layout-stream'
import { pruneTransientTabsInWorkspace } from './workspace-layout-transient-tab-overlay'
import { nameBasedLoadContext } from '../../../../shared/workspace-layout/persistence/workspace-layout-minted-ids'
import { loadWorkspaceLayoutWithoutReport } from '../../../../shared/workspace-layout/persistence/workspace-layout-load'

function createMultiPartitionHarness(profile: JinjingScaleProfile) {
  let hostIds: ExecutionHostId[] = [...profile.hostIds]
  const sessions = new Map<WorkspaceSessionPartitionId, WorkspaceSessionState>(
    profile.sessionsByHost
  )
  const sessionListeners = new Set<
    (hostId: WorkspaceSessionPartitionId | null, workspaces?: ReadonlySet<string>) => void
  >()
  const opEndListeners = new Set<(hostIds: readonly WorkspaceSessionPartitionId[] | null) => void>()
  const stateListeners = new Set<(domains?: readonly string[]) => void>()
  let liveTitleValue = 'Terminal 0'
  let generatedTitles = false
  let cachedWorktrees = Object.values(profile.worktreesByRepo).flat()
  let repos = [...profile.repos]
  let bindingVersion = 0
  const hostGenerations = new Map<WorkspaceSessionPartitionId, Map<string, number>>()
  let rendererGeneration: string | null = 'gen-1'
  const emptySession = getDefaultWorkspaceSession()

  const store = {
    getWorkspaceSession: (hostId: WorkspaceSessionPartitionId) =>
      sessions.get(hostId) ?? emptySession,
    getWorkspaceSessionHostIds: () => hostIds,
    getAllWorkspaceSessionPartitionIds: () => hostIds,
    getRepos: () => repos,
    getSettings: () => ({ ...getDefaultSettings('/tmp'), tabAutoGenerateTitle: generatedTitles }),
    getPtyBindingGeneration: (hostId: WorkspaceSessionPartitionId, leafId: string) =>
      hostGenerations.get(hostId)?.get(leafId),
    getPtyBindingGenerations: (hostId: WorkspaceSessionPartitionId) =>
      hostGenerations.get(hostId) ?? new Map<string, number>(),
    getPtyBindingGenerationVersion: () => bindingVersion,
    getHeldLayouts: () => undefined,
    onWorkspaceSessionWritten: (
      listener: (
        hostId: WorkspaceSessionPartitionId | null,
        workspaces?: ReadonlySet<string>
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
    onStateWritten: (listener: (domains?: readonly string[]) => void) => {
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
    liveTitle: () => liveTitleValue,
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
    rendererGeneration: () => rendererGeneration
  })

  const surfaceIndex = new TerminalSurfaceIndex({
    reads: () => stream,
    hostIds: () => hostIds,
    homeHostId,
    savedSession: (hostId) => sessions.get(hostId) ?? null,
    cacheOwner: () => store,
    onStateWritten: store.onStateWritten,
    routeListingToken,
    generatedTitlesEnabled: () => generatedTitles,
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

  const warmUp = () => {
    surfaceIndex.surfaces()
    sessionRows.refresh(undefined, false)
  }

  const commitCommand = (hostId: ExecutionHostId, command: LayoutCommand) => {
    const current = sessions.get(hostId)!
    const change = applyCommandToSession(hostId, current, command)
    expect(change.value.ok).toBe(true)
    if (change.session) {
      sessions.set(hostId, change.session)
      for (const listener of sessionListeners) {
        listener(hostId, change.workspaces)
      }
      for (const listener of opEndListeners) {
        listener([hostId])
      }
    }
    return change
  }

  return {
    store,
    sessions,
    stream,
    surfaceIndex,
    sessionRows,
    viewReports,
    warmUp,
    commitCommand,
    setLiveTitle: (title: string) => {
      liveTitleValue = title
    },
    setGeneratedTitles: (enabled: boolean) => {
      generatedTitles = enabled
    },
    setHostIds: (next: ExecutionHostId[]) => {
      hostIds = next
    },
    setRendererGeneration: (gen: string | null) => {
      rendererGeneration = gen
    },
    refreshNonTwinWorktrees: () => {
      cachedWorktrees = cachedWorktrees.map((w) => ({ ...w }))
    },
    addTwinRepoAndMoveListing: () => {
      const targetRepo = repos[0]!
      repos = [
        ...repos,
        { ...targetRepo, executionHostId: 'ssh:target-1', connectionId: 'target-1' }
      ]
      for (const listener of stateListeners) {
        listener(['repos'])
      }
      cachedWorktrees = cachedWorktrees.map((w, idx) =>
        idx === 0 ? { ...w, hostId: 'ssh:target-1' } : w
      )
    },
    bumpBindingVersion: () => {
      bindingVersion += 1
    },
    writeSessionRaw: (
      hostId: ExecutionHostId,
      next: WorkspaceSessionState,
      ws?: ReadonlySet<string>
    ) => {
      sessions.set(hostId, next)
      for (const listener of sessionListeners) {
        listener(hostId, ws)
      }
      for (const listener of opEndListeners) {
        listener([hostId])
      }
    },
    cleanup: () => {
      surfaceIndex.stop()
      sub.unsubscribe()
      forgetSavedPartitionLayout(store)
    }
  }
}

describe.runIf(ORCA_LAYOUT_OWNER_IS_MAIN)('Jinjing-scale derived-map fallback counters', () => {
  const profile = buildJinjingScaleProfile()

  beforeEach(() => {
    resetLayoutFallbackCounters()
  })

  it('builds exact Jinjing scale (3,925 worktrees, 366 repos, 8 partitions, 1,850 leaves)', () => {
    expect(profile.repos.length).toBe(JINJING_SCALE.repos)
    expect(profile.hostIds.length).toBe(JINJING_SCALE.partitions)
    expect(profile.hostByWorktree.size).toBe(JINJING_SCALE.worktrees)
    expect(profile.leafCount).toBe(JINJING_SCALE.leaves)
  })

  it('keeps projection, saved-partition, shown-layouts, surface-index, and session-rows incremental (0 fallbacks) on common flows', () => {
    const h = createMultiPartitionHarness(profile)
    try {
      h.warmUp()
      resetLayoutFallbackCounters()

      const ws = profile.worktreesByHost.get(LOCAL_EXECUTION_HOST_ID)![0]!
      const tabId = 'tab-local-0'
      const leafId = 'leaf-local-0'
      const groupId = 'grp-local-0'

      // 1. Rename tab
      h.commitCommand(LOCAL_EXECUTION_HOST_ID, {
        type: 'renameTab',
        workspace: ws,
        tabId,
        kind: 'custom',
        title: 'Renamed Shell'
      })
      h.surfaceIndex.surfaces()
      h.sessionRows.refresh(undefined, true)

      // 2. Create second tab + reorder
      const created = h.commitCommand(LOCAL_EXECUTION_HOST_ID, {
        type: 'createTerminalTab',
        workspace: ws,
        tabId: 'tab-local-extra',
        leafId: 'leaf-local-extra',
        groupId
      })
      expect(created.value.ok).toBe(true)
      h.surfaceIndex.surfaces()
      h.sessionRows.refresh(undefined, true)

      h.commitCommand(LOCAL_EXECUTION_HOST_ID, {
        type: 'moveTab',
        workspace: ws,
        tabId: 'tab-local-extra',
        toGroupId: groupId,
        index: 0
      })
      h.surfaceIndex.surfaces()
      h.sessionRows.refresh(undefined, true)

      // 3. Split pane + close split pane
      h.commitCommand(LOCAL_EXECUTION_HOST_ID, {
        type: 'splitPane',
        workspace: ws,
        tabId,
        leafId,
        newLeafId: 'leaf-local-split',
        direction: 'vertical'
      })
      h.surfaceIndex.surfaces()
      h.sessionRows.refresh(undefined, true)

      h.commitCommand(LOCAL_EXECUTION_HOST_ID, {
        type: 'closePane',
        workspace: ws,
        tabId,
        leafId: 'leaf-local-split'
      })
      h.surfaceIndex.surfaces()
      h.sessionRows.refresh(undefined, true)

      // 4. Close the extra tab (workspace stays alive)
      h.commitCommand(LOCAL_EXECUTION_HOST_ID, {
        type: 'closeTabs',
        workspace: ws,
        tabIds: ['tab-local-extra']
      })
      h.surfaceIndex.surfaces()
      h.sessionRows.refresh(undefined, true)

      // 5. Sleep + wake pane
      const now = 1_700_000_999_000
      const paneKey = `${tabId}:${leafId}`
      h.commitCommand(LOCAL_EXECUTION_HOST_ID, {
        type: 'sleep',
        workspace: ws,
        paneKeys: [paneKey],
        records: [
          {
            paneKey,
            tabId,
            worktreeId: ws,
            agent: 'claude',
            providerSession: { key: 'session_id', id: 'sleep-1' },
            prompt: 'sleep test',
            state: 'done',
            capturedAt: now,
            updatedAt: now
          }
        ],
        recordOnly: true
      })
      h.surfaceIndex.surfaces()
      h.sessionRows.refresh(undefined, true)

      h.commitCommand(LOCAL_EXECUTION_HOST_ID, {
        type: 'wake',
        workspace: ws,
        paneKeys: [paneKey],
        recordOnly: true
      })
      h.surfaceIndex.surfaces()
      h.sessionRows.refresh(undefined, true)

      // 6. Focus / view report update
      h.viewReports.recordWindow(1, 'gen-1', { [ws]: { activeGroupId: groupId } })
      h.sessionRows.refresh(undefined, true)

      // 7. Non-twin worktree refresh
      h.refreshNonTwinWorktrees()
      h.surfaceIndex.surfaces()
      h.sessionRows.refresh(undefined, true)

      // 8. Live title update
      h.setLiveTitle('Updated Live Title')
      h.stream.markLiveTitlesDirty(paneKey)

      expect(readLayoutFallbackCounter('projection.full_route')).toBe(0)
      expect(readLayoutFallbackCounter('projection.partition_whole_refresh')).toBe(0)
      expect(readLayoutFallbackCounter('saved_partition.whole_load')).toBe(0)
      expect(readLayoutFallbackCounter('runtime_overlay.tombstone_whole_load')).toBe(0)
      expect(readLayoutFallbackCounter('runtime_overlay.unindexed_scan')).toBe(0)
      expect(readLayoutFallbackCounter('shown_layouts.full_scan')).toBe(0)
      expect(readLayoutFallbackCounter('surface_index.routes_rebuild')).toBe(0)
      expect(readLayoutFallbackCounter('surface_index.full_shares_rebuild')).toBe(0)
      expect(readLayoutFallbackCounter('surface_index.whole_projection_fallback')).toBe(0)
      expect(readLayoutFallbackCounter('session_rows.full_refresh')).toBe(0)

      // Finding (R2 req 4): closing the last tab of a workspace removes the workspace from the partition,
      // causing applyIncrementalSurfaceUpdate to decline (!workspace) -> 1 surface_index.full_shares_rebuild
      // and 1 session_rows.full_refresh (rebuilt worktreeIds Set).
      h.commitCommand(LOCAL_EXECUTION_HOST_ID, {
        type: 'closeTabs',
        workspace: ws,
        tabIds: [tabId]
      })
      h.surfaceIndex.surfaces()
      h.sessionRows.refresh(undefined, true)
      expect(readLayoutFallbackCounter('surface_index.full_shares_rebuild')).toBe(1)
      expect(readLayoutFallbackCounter('session_rows.full_refresh')).toBe(1)
    } finally {
      h.cleanup()
    }
  })

  it('bounds legitimate fallback triggers for projection, saved-partition, shown-layouts, surface-index, and session-rows', () => {
    const h = createMultiPartitionHarness(profile)
    try {
      h.warmUp()
      resetLayoutFallbackCounters()

      // Legitimate bulk write > 64 workspaces triggers 1 saved_partition.whole_load, 1 partition_whole_refresh, 1 full_route, 1 shown_layouts.full_scan
      const localWts = profile.worktreesByHost.get(LOCAL_EXECUTION_HOST_ID)!.slice(0, 65)
      const currentLocal = h.sessions.get(LOCAL_EXECUTION_HOST_ID)!
      const nextTabsByWorktree = { ...currentLocal.tabsByWorktree }
      for (const ws of localWts) {
        const rows = nextTabsByWorktree[ws]
        if (rows?.[0]) {
          nextTabsByWorktree[ws] = [{ ...rows[0], title: 'Bulk Title' }]
        }
      }
      h.writeSessionRaw(LOCAL_EXECUTION_HOST_ID, {
        ...currentLocal,
        tabsByWorktree: nextTabsByWorktree
      })
      expect(readLayoutFallbackCounter('saved_partition.whole_load')).toBe(1)
      expect(readLayoutFallbackCounter('projection.partition_whole_refresh')).toBe(1)
      expect(readLayoutFallbackCounter('projection.full_route')).toBe(1)
      expect(readLayoutFallbackCounter('shown_layouts.full_scan')).toBe(1)

      // Legitimate twin-repo listing move triggers 1 surface_index.routes_rebuild
      resetLayoutFallbackCounters()
      h.addTwinRepoAndMoveListing()
      h.surfaceIndex.surfaces()
      expect(readLayoutFallbackCounter('surface_index.routes_rebuild')).toBe(1)

      // Legitimate generated-title setting toggle triggers 1 surface_index.full_shares_rebuild
      resetLayoutFallbackCounters()
      h.setGeneratedTitles(true)
      h.surfaceIndex.surfaces()
      expect(readLayoutFallbackCounter('surface_index.full_shares_rebuild')).toBe(1)

      // Legitimate renderer generation change triggers 1 session_rows.full_refresh
      resetLayoutFallbackCounters()
      h.setRendererGeneration('gen-2')
      h.sessionRows.refresh(undefined, true)
      expect(readLayoutFallbackCounter('session_rows.full_refresh')).toBe(1)

      // Legitimate duplicate tab ID across two partitions triggers 1 surface_index.whole_projection_fallback
      resetLayoutFallbackCounters()
      const wsLocal = profile.worktreesByHost.get(LOCAL_EXECUTION_HOST_ID)![0]!
      const wsSsh = profile.worktreesByHost.get('ssh:target-1')![0]!
      const localBase = h.sessions.get(LOCAL_EXECUTION_HOST_ID)!
      const sshBase = h.sessions.get('ssh:target-1')!
      const dupTabId = localBase.tabsByWorktree[wsLocal]![0]!.id
      const dupSshRow = { ...sshBase.tabsByWorktree[wsSsh]![0]!, id: dupTabId }
      const dupSshLayout = sshBase.terminalLayoutsByTabId[sshBase.tabsByWorktree[wsSsh]![0]!.id]!
      h.writeSessionRaw('ssh:target-1', {
        ...sshBase,
        tabsByWorktree: { ...sshBase.tabsByWorktree, [wsSsh]: [dupSshRow] },
        terminalLayoutsByTabId: { ...sshBase.terminalLayoutsByTabId, [dupTabId]: dupSshLayout },
        unifiedTabs: {
          ...sshBase.unifiedTabs,
          [wsSsh]: [{ ...sshBase.unifiedTabs![wsSsh]![0]!, id: dupTabId, entityId: dupTabId }]
        },
        tabGroups: {
          ...sshBase.tabGroups,
          [wsSsh]: [
            { ...sshBase.tabGroups![wsSsh]![0]!, activeTabId: dupTabId, tabOrder: [dupTabId] }
          ]
        }
      })
      h.surfaceIndex.surfaces()
      expect(readLayoutFallbackCounter('surface_index.whole_projection_fallback')).toBe(1)
    } finally {
      h.cleanup()
    }
  })

  it('counts unwatched_whole_load, runtime_overlay fallbacks, shown_layouts.full_scan, and window_drafts.full_drawn_scan cleanly', () => {
    const localSession = profile.sessionsByHost.get(LOCAL_EXECUTION_HOST_ID)!

    // 1. Unwatched read with bindingVersion === undefined -> 1 projection.unwatched_whole_load
    readUnwatchedOverlaidPartition(
      LOCAL_EXECUTION_HOST_ID,
      {
        getWorkspaceSession: () => localSession,
        getWorkspaceSessionHostIds: () => [LOCAL_EXECUTION_HOST_ID],
        getPtyBindingGeneration: () => undefined,
        getHeldLayouts: () => undefined
      },
      new Map()
    )
    expect(readLayoutFallbackCounter('projection.unwatched_whole_load')).toBe(1)

    // 2. Runtime overlay with legacy tombstones -> 1 runtime_overlay.tombstone_whole_load
    resetLayoutFallbackCounters()
    const wsForTombstone = profile.worktreesByHost.get(LOCAL_EXECUTION_HOST_ID)![0]!
    const tombstoneSession: WorkspaceSessionState = {
      ...localSession,
      terminalSurfaceTombstonesByPaneKey: {
        'tab-legacy:leaf-legacy': {
          worktreeId: wsForTombstone,
          parentTabId: 'tab-legacy',
          leafId: 'leaf-legacy',
          ptyId: 'pty-legacy',
          incarnationId: 'inc-legacy',
          retiredAt: 1_700_000_000_000
        }
      }
    }
    const tombstoneBase = readSavedPartition(LOCAL_EXECUTION_HOST_ID, tombstoneSession)
    createPartitionOverlay(LOCAL_EXECUTION_HOST_ID, tombstoneSession, tombstoneBase.load, {
      getPtyBindingGeneration: () => 1,
      getPtyBindingGenerationVersion: () => 1,
      getHeldLayouts: () => undefined
    })
    expect(readLayoutFallbackCounter('runtime_overlay.tombstone_whole_load')).toBe(1)

    // 3. Runtime overlay without getPtyBindingGenerations -> 1 runtime_overlay.unindexed_scan
    resetLayoutFallbackCounters()
    const cacheOwner = {}
    const freshLocalSession: WorkspaceSessionState = { ...localSession }
    const cleanBase = readSavedPartition(LOCAL_EXECUTION_HOST_ID, freshLocalSession, cacheOwner)
    forgetSavedPartitionLayout(cacheOwner)
    createPartitionOverlay(LOCAL_EXECUTION_HOST_ID, freshLocalSession, cleanBase.load, {
      getPtyBindingGeneration: () => undefined,
      getPtyBindingGenerationVersion: () => 1,
      getHeldLayouts: () => undefined
    })
    expect(readLayoutFallbackCounter('runtime_overlay.unindexed_scan')).toBe(1)

    // 4. Transient tab collision fallback -> 1 runtime_overlay.transient_collision_whole_load
    resetLayoutFallbackCounters()
    const ws0 = profile.worktreesByHost.get(LOCAL_EXECUTION_HOST_ID)![0]!
    const baseRow = localSession.tabsByWorktree[ws0]![0]!
    const collidingSession: WorkspaceSessionState = {
      ...localSession,
      tabsByWorktree: {
        ...localSession.tabsByWorktree,
        // Row without terminalLayoutsByTabId forces storedShareRefs() to return null.
        [ws0]: [{ ...baseRow, id: 'tab-colliding-diff' }]
      },
      unifiedTabs: {
        ...localSession.unifiedTabs,
        [ws0]: [
          {
            id: 'tab-colliding-diff',
            entityId: 'diff::file.ts',
            contentType: 'diff',
            label: 'file.ts',
            groupId: 'grp-local-0',
            worktreeId: ws0,
            executionHostId: LOCAL_EXECUTION_HOST_ID,
            sortOrder: 0,
            createdAt: 1_700_000_000_000,
            customLabel: null,
            color: null
          }
        ]
      }
    }
    const collidingLoaded = loadWorkspaceLayoutWithoutReport(
      LOCAL_EXECUTION_HOST_ID,
      collidingSession,
      nameBasedLoadContext()
    )
    pruneTransientTabsInWorkspace(
      LOCAL_EXECUTION_HOST_ID,
      collidingSession,
      ws0,
      collidingLoaded.layout.workspaces[ws0]!,
      undefined,
      () => nameBasedLoadContext()
    )
    expect(readLayoutFallbackCounter('runtime_overlay.transient_collision_whole_load')).toBe(1)

    // 5. shownLayouts incremental vs recheckAll
    resetLayoutFallbackCounters()
    const shown = shownLayouts()
    const emptyMap = new Map()
    updateShownLayouts(
      shown,
      emptyMap,
      { liveTitle: () => null, paneStartFact: () => null },
      {
        liveRefs: new Set(),
        reprojected: true,
        recheckAll: false,
        changedKeys: new Set()
      }
    )
    expect(readLayoutFallbackCounter('shown_layouts.full_scan')).toBe(0)
    updateShownLayouts(
      shown,
      emptyMap,
      { liveTitle: () => null, paneStartFact: () => null },
      {
        liveRefs: new Set(),
        reprojected: false,
        recheckAll: true
      }
    )
    expect(readLayoutFallbackCounter('shown_layouts.full_scan')).toBe(1)

    // 6. window_drafts.full_drawn_scan: 0 on scoped write, 1 on unscoped write across drawn workspaces
    resetLayoutFallbackCounters()
    const drawn = new Set(profile.worktreesByHost.get(LOCAL_EXECUTION_HOST_ID)!)
    const tracker = new DraftWriteWindowTracker()
    const draftSync = createWindowDraftSync({
      windowKey: 'window-main',
      epoch: 'epoch-1',
      drawn,
      wanted: () => true,
      shows: () => true,
      getShownLayout: () => undefined,
      getWorkspaceEditorDrafts: () => undefined,
      visible: { drafts: (_k, d) => d, browserHydration: (_k, b) => b },
      nextSeq: () => 1,
      onEvent: () => {}
    })
    tracker.noteWrite(new Set([ws0]), 'window-main')
    const scoped = tracker.take()
    draftSync.sync(scoped.keys!, scoped.writerOf)
    expect(readLayoutFallbackCounter('window_drafts.full_drawn_scan')).toBe(0)

    tracker.noteWrite(undefined, null)
    const unscoped = tracker.take()
    draftSync.sync(unscoped.keys!, unscoped.writerOf)
    expect(readLayoutFallbackCounter('window_drafts.full_drawn_scan')).toBe(1)
  })

  it('tracks composed window graph, stale-leaves scan, and leaf identity fallbacks at 1,850 leaves', async () => {
    const h = createMultiPartitionHarness(profile)
    try {
      h.warmUp()
      const mainSurfaces = h.surfaceIndex.surfaces()
      expect(mainSurfaces.leaves.length).toBe(JINJING_SCALE.leaves)

      const mountedByKey = new Map(
        mainSurfaces.leaves.slice(0, 4).map((leaf, i) => [
          `${leaf.tabId}::${leaf.leafId}`,
          {
            tabId: leaf.tabId,
            leafId: leaf.leafId,
            paneRuntimeId: i + 1,
            parked: false,
            paneTitle: null
          }
        ])
      )
      const steadyGraph: RuntimeSyncWindowGraph = {
        tabs: [],
        leaves: [],
        mountedLeaves: [...mountedByKey.values()]
      }

      resetLayoutFallbackCounters()
      composeMainTerminalSurfaces(
        steadyGraph,
        mainSurfaces,
        () => null,
        () => false,
        mountedByKey
      )
      expect(readLayoutFallbackCounter('window_graph.non_main_filter_rebuild')).toBe(0)
      expect(readLayoutFallbackCounter('window_graph.mounted_map_rebuild')).toBe(0)

      // Legitimate fallback: missing mountedByKey + fresh non-main tabs/leaves arrays
      const uncachedGraph: RuntimeSyncWindowGraph = {
        tabs: [
          {
            tabId: 'remote-tab-1',
            worktreeId: 'runtime-wt-1',
            title: 'Remote',
            activeLeafId: 'remote-leaf-1',
            layout: { type: 'leaf', leafId: 'remote-leaf-1' }
          }
        ],
        leaves: [
          {
            tabId: 'remote-tab-1',
            worktreeId: 'runtime-wt-1',
            leafId: 'remote-leaf-1',
            paneRuntimeId: 99,
            ptyId: null,
            paneTitle: null
          }
        ],
        mountedLeaves: [...mountedByKey.values()]
      }
      composeMainTerminalSurfaces(
        uncachedGraph,
        mainSurfaces,
        () => null,
        () => false
      )
      expect(readLayoutFallbackCounter('window_graph.non_main_filter_rebuild')).toBe(2)
      expect(readLayoutFallbackCounter('window_graph.mounted_map_rebuild')).toBe(1)

      // Repeating with same uncachedGraph array refs and same mainSurfaces hits WeakMap cache (0 new rebuilds)
      resetLayoutFallbackCounters()
      composeMainTerminalSurfaces(
        uncachedGraph,
        mainSurfaces,
        () => null,
        () => false,
        mountedByKey
      )
      expect(readLayoutFallbackCounter('window_graph.non_main_filter_rebuild')).toBe(0)
      expect(readLayoutFallbackCounter('window_graph.mounted_map_rebuild')).toBe(0)

      // TerminalLeafIdentity: incremental replaceLeaves passes changedProcesslessLeaves (0 full scans); omitted triggers 1
      const source = new TerminalIdentitySource(() => {})
      const initialLeaves = new Map(
        mainSurfaces.leaves.map((leaf, index) => [
          runtimeLeafKey(leaf.tabId, leaf.leafId),
          buildSyncedLeafRecord({
            leaf: { ...leaf, paneRuntimeId: index },
            existing: undefined,
            existingPty: undefined,
            ptyId: null,
            ptyGeneration: 0,
            connected: false,
            writable: false,
            graphSyncedAt: 0
          })
        ])
      )
      source.replaceLeaves(initialLeaves, [...initialLeaves.keys()])
      resetLayoutFallbackCounters()

      const firstKey = initialLeaves.keys().next().value!
      const nextLeaves = new Map(source.leaves)
      nextLeaves.set(firstKey, { ...nextLeaves.get(firstKey)!, ptyId: 'pty-1', ptyGeneration: 1 })
      source.replaceLeaves(nextLeaves, [firstKey])
      expect(readLayoutFallbackCounter('window_graph.processless_leaves_full_scan')).toBe(0)

      const nextLeaves2 = new Map(source.leaves)
      nextLeaves2.set(firstKey, { ...nextLeaves2.get(firstKey)!, ptyId: null, ptyGeneration: 2 })
      source.replaceLeaves(nextLeaves2)
      expect(readLayoutFallbackCounter('window_graph.processless_leaves_full_scan')).toBe(1)

      // OrcaRuntimeService.syncWindowGraph: steady 1,850-leaf sync hits 0 stale_leaves_full_scan;
      // dropping 1 leaf (closePane/closeTab) triggers 1 full scan over all 1,850 previousLeaves (Finding).
      const runtime = new OrcaRuntimeService()
      runtime.attachWindow(1)
      const fullGraph: RuntimeSyncWindowGraph = {
        tabs: mainSurfaces.tabs,
        leaves: mainSurfaces.leaves
      }
      await runtime.syncWindowGraph(1, fullGraph)
      resetLayoutFallbackCounters()

      await runtime.syncWindowGraph(1, fullGraph)
      expect(readLayoutFallbackCounter('window_graph.stale_leaves_full_scan')).toBe(0)

      await runtime.syncWindowGraph(1, {
        tabs: mainSurfaces.tabs,
        leaves: mainSurfaces.leaves.slice(1)
      })
      expect(readLayoutFallbackCounter('window_graph.stale_leaves_full_scan')).toBe(1)
    } finally {
      h.cleanup()
    }
  })
})
