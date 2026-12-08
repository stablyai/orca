// Scale contract (R2; guards #59787, #59764, #59788): at Jinjing's scale (3,925 worktrees,
// 366 repos, 8 partitions, 1,850 leaves), renderer keyed session writes, view-record building,
// host routing, and layout frame store patches stay incremental (0 fallbacks) on common flows
// and hit bounded counts on legitimate fallback triggers.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createTestStore, seedStore } from '@/store/testing/app-store-test-fixture'
import { makeOpenFile } from '@/store/slices/editor/types/open-file.test-fixture'
import { linkRecordWrite } from '@/store/record-transitions/keyed-record-transitions'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { TEST_REPO } from '@/store/repos/repo.test-fixture'
import { buildLayoutFrameStorePatch } from '@/store/workspace-layout/frames/workspace-layout-frame-store-patch'
import { buildLayoutFrameSlices } from '@/store/workspace-layout/frames/workspace-layout-frame-slices'
import { openWorkspaceLayoutFrameSync } from '@/runtime/workspace-layout/frames/workspace-layout-frame-sync'
import { layoutFrameFlushPatch } from '@/runtime/workspace-layout/frames/workspace-layout-frame-builds'
import { holdTabPaneTree } from '@/runtime/workspace-layout/intents/layout-owner-pane-tree-holds'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import { MAIN_WINDOW_KEY } from '../../../../../shared/window-ownership/window-claims'
import {
  buildJinjingScaleProfile,
  JINJING_HOST_IDS,
  JINJING_SCALE,
  type JinjingScaleProfile
} from '../../../../../shared/workspace-layout/jinjing-scale.test-fixture'
import { LAYOUT_CACHE_ORACLE_ENV } from '../../../../../shared/workspace-layout/layout-cache-oracle-diff'
import {
  readLayoutFallbackCounter,
  resetLayoutFallbackCounters
} from '../../../../../shared/workspace-layout/layout-fallback-counters'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../../shared/workspace-layout/layout-owner-switch'
import type { PublishedWorkspaceLayout } from '../../../../../shared/workspace-layout/published-layout/workspace-layout-published'
import type { WorkspaceSessionState } from '../../../../../shared/workspace-session/workspace-session-state-types'
import { worktreeWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import { AcknowledgedWorkspaceSessionEntries } from './workspace-session-acknowledged-entries'
import {
  entriesWithMainOwnedView,
  forgetWindowLayoutCopies,
  patchWithMainOwnedView
} from './main-owned-session-saves'
import { setWindowOwnership } from './main-owned-session-write-dedup.test-fixture'
import { PartitionSaveIndex } from './partition-save-index'
import {
  buildWorkspaceSessionHostSnapshots,
  type SessionApi
} from './workspace-session-host-persistence'
import { subscribeWorkspaceSessionHostWrites } from './workspace-session-host-write-subscriber'

function seedJinjingRendererStore(
  store: ReturnType<typeof createTestStore>,
  profile: JinjingScaleProfile,
  ownedWorktreeIds?: ReadonlySet<string>
) {
  const tabsByWorktree: ReturnType<typeof store.getState>['tabsByWorktree'] = {}
  const unifiedTabsByWorktree: ReturnType<typeof store.getState>['unifiedTabsByWorktree'] = {}
  const groupsByWorktree: ReturnType<typeof store.getState>['groupsByWorktree'] = {}
  const layoutByWorktree: ReturnType<typeof store.getState>['layoutByWorktree'] = {}
  const activeGroupIdByWorktree: ReturnType<typeof store.getState>['activeGroupIdByWorktree'] = {}
  const activeTabIdByWorktree: ReturnType<typeof store.getState>['activeTabIdByWorktree'] = {}
  const terminalLayoutsByTabId: ReturnType<typeof store.getState>['terminalLayoutsByTabId'] = {}

  for (const hostId of JINJING_HOST_IDS) {
    const session = profile.sessionsByHost.get(hostId)!
    for (const [ws, rows] of Object.entries(session.tabsByWorktree)) {
      if (ownedWorktreeIds && !ownedWorktreeIds.has(ws)) {
        continue
      }
      tabsByWorktree[ws] = rows.map((row) => ({ ...row }))
      if (session.unifiedTabs?.[ws]) {
        unifiedTabsByWorktree[ws] = session.unifiedTabs[ws]!.map((tab) => ({ ...tab }))
      }
      if (session.tabGroups?.[ws]) {
        groupsByWorktree[ws] = session.tabGroups[ws]!.map((group) => ({ ...group }))
      }
      if (session.tabGroupLayouts?.[ws]) {
        layoutByWorktree[ws] = session.tabGroupLayouts[ws]!
      }
      if (session.activeGroupIdByWorktree?.[ws]) {
        activeGroupIdByWorktree[ws] = session.activeGroupIdByWorktree[ws]!
      }
      if (session.activeTabIdByWorktree?.[ws]) {
        activeTabIdByWorktree[ws] = session.activeTabIdByWorktree[ws]!
      }
      for (const row of rows) {
        const layout = session.terminalLayoutsByTabId[row.id]
        if (layout) {
          terminalLayoutsByTabId[row.id] = layout
        }
      }
    }
  }

  const firstLocal = ownedWorktreeIds
    ? [...ownedWorktreeIds][0]!
    : profile.worktreesByHost.get(LOCAL_EXECUTION_HOST_ID)![0]!
  const firstTabId = tabsByWorktree[firstLocal]?.[0]?.id ?? null

  seedStore(store, {
    repos: [...profile.repos],
    worktreesByRepo: profile.worktreesByRepo,
    activeRepoId: profile.repos[0]!.id,
    activeWorktreeId: firstLocal,
    activeWorkspaceKey: worktreeWorkspaceKey(firstLocal),
    activeWorkspaceExecutionHostId: LOCAL_EXECUTION_HOST_ID,
    activeTabId: firstTabId,
    tabsByWorktree,
    unifiedTabsByWorktree,
    groupsByWorktree,
    layoutByWorktree,
    activeGroupIdByWorktree,
    activeTabIdByWorktree,
    terminalLayoutsByTabId,
    hydratedRuntimeSessionHostIds: ['runtime:env-1', 'runtime:env-2', 'runtime:env-3'],
    workspaceSessionReady: true,
    hydrationSucceeded: true
  })
}

function createNoopSessionApi(onPatchEntries?: () => void): SessionApi {
  return {
    get: async () => ({
      activeRepoId: null,
      activeWorktreeId: null,
      activeTabId: null,
      tabsByWorktree: {},
      terminalLayoutsByTabId: {}
    }),
    patch: async () => {},
    patchEntries: async () => {
      onPatchEntries?.()
      return { status: 'applied' }
    }
  }
}

describe.runIf(ORCA_LAYOUT_OWNER_IS_MAIN)('Jinjing-scale renderer fallback counters', () => {
  const profile = buildJinjingScaleProfile()
  const localWts = profile.worktreesByHost.get(LOCAL_EXECUTION_HOST_ID)!

  beforeEach(() => {
    vi.useFakeTimers()
    forgetWindowLayoutCopies()
    resetLayoutFallbackCounters()
    setWindowOwnership({ windowKey: MAIN_WINDOW_KEY, windowKind: 'main' })
  })

  afterEach(() => {
    vi.useRealTimers()
    forgetWindowLayoutCopies()
    setWindowOwnership(null)
  })

  it('keeps steady-state title updates in main and pop-out windows at 0 renderer save fallbacks', async () => {
    expect(profile.leafCount).toBe(JINJING_SCALE.leaves)
    const store = createTestStore()
    seedJinjingRendererStore(store, profile)
    const acknowledged = new AcknowledgedWorkspaceSessionEntries()
    let flushNow: () => Promise<void> = async () => {}
    let patchEntriesCalls = 0

    const unsub = subscribeWorkspaceSessionHostWrites({
      store,
      api: createNoopSessionApi(() => {
        patchEntriesCalls += 1
      }),
      acknowledged,
      debounceMs: 150,
      onReady: (controls) => {
        flushNow = controls.flushNow
      }
    })
    try {
      // Initial baseline write settles acknowledged entries and windowLayoutCopies.
      await vi.advanceTimersByTimeAsync(200)
      await flushNow()

      resetLayoutFallbackCounters()
      patchEntriesCalls = 0

      // Main-window persisted title updates stay on the keyed path with 0 fallbacks.
      const tabId = 'tab-local-0'
      store.getState().updateTabTitle(tabId, 'Claude Code — Keyed 1')
      await vi.advanceTimersByTimeAsync(200)
      await flushNow()

      store.getState().updateTabTitle(tabId, 'Codex — Keyed 2')
      await vi.advanceTimersByTimeAsync(200)
      await flushNow()

      expect(patchEntriesCalls).toBe(2)
      expect(readLayoutFallbackCounter('renderer_save.keyed_write_declined')).toBe(0)
      expect(readLayoutFallbackCounter('renderer_save.whole_host_split')).toBe(0)
      expect(readLayoutFallbackCounter('renderer_save.whole_snapshot_persist')).toBe(0)
      expect(readLayoutFallbackCounter('renderer_save.host_routing_rebuild')).toBe(0)
      expect(readLayoutFallbackCounter('renderer_save.partition_index_rebuild')).toBe(0)
      expect(readLayoutFallbackCounter('renderer_save.view_record_whole_workspaces')).toBe(0)
      expect(readLayoutFallbackCounter('renderer_save.view_record_loader_fallback')).toBe(0)
      expect(readLayoutFallbackCounter('renderer_save.whole_field_view_build')).toBe(0)
      expect(readLayoutFallbackCounter('window_view_record.whole_loader_load')).toBe(0)

      // Focus change, visit recency stamp, and per-worktree tab/group/type focus switches
      // stay on the keyed path with 0 whole-host splits and 0 keyed declines.
      const nextWs = localWts[1]!
      store.setState({
        activeRepoId: 'repo-0',
        activeWorktreeId: nextWs,
        activeWorkspaceKey: worktreeWorkspaceKey(nextWs),
        activeWorkspaceExecutionHostId: LOCAL_EXECUTION_HOST_ID,
        activeTabId: 'tab-local-1'
      })
      store.getState().markWorktreeVisited(nextWs, 1_700_000_999_000, LOCAL_EXECUTION_HOST_ID)
      await vi.advanceTimersByTimeAsync(200)
      await flushNow()

      const cur = store.getState()
      store.setState({
        activeTabIdByWorktree: linkRecordWrite(
          { ...cur.activeTabIdByWorktree, [nextWs]: 'tab-local-1' },
          cur.activeTabIdByWorktree,
          [nextWs]
        ),
        activeGroupIdByWorktree: linkRecordWrite(
          { ...cur.activeGroupIdByWorktree, [nextWs]: 'grp-local-1' },
          cur.activeGroupIdByWorktree,
          [nextWs]
        ),
        activeTabTypeByWorktree: linkRecordWrite(
          { ...cur.activeTabTypeByWorktree, [nextWs]: 'terminal' as const },
          cur.activeTabTypeByWorktree,
          [nextWs]
        )
      })
      await vi.advanceTimersByTimeAsync(200)
      await flushNow()

      expect(patchEntriesCalls).toBe(4)
      expect(readLayoutFallbackCounter('renderer_save.keyed_write_declined')).toBe(0)
      expect(readLayoutFallbackCounter('renderer_save.whole_host_split')).toBe(0)
      expect(readLayoutFallbackCounter('renderer_save.whole_snapshot_persist')).toBe(0)
      expect(readLayoutFallbackCounter('renderer_save.host_routing_rebuild')).toBe(0)
      expect(readLayoutFallbackCounter('renderer_save.partition_index_rebuild')).toBe(0)
    } finally {
      unsub()
    }

    // Pop-out window (owns 1 workspace, full 3,925-worktree catalog) title update stays at 0 fallbacks.
    forgetWindowLayoutCopies()
    setWindowOwnership({ windowKey: 'window-popout-1', windowKind: 'workspace' })
    const popStore = createTestStore()
    seedJinjingRendererStore(popStore, profile, new Set([localWts[0]!]))
    const popAck = new AcknowledgedWorkspaceSessionEntries()
    let popFlush: () => Promise<void> = async () => {}
    let popPatchEntriesCalls = 0

    const unsubPop = subscribeWorkspaceSessionHostWrites({
      store: popStore,
      api: createNoopSessionApi(() => {
        popPatchEntriesCalls += 1
      }),
      acknowledged: popAck,
      debounceMs: 150,
      onReady: (controls) => {
        popFlush = controls.flushNow
      }
    })
    try {
      await vi.advanceTimersByTimeAsync(200)
      await popFlush()
      resetLayoutFallbackCounters()
      popPatchEntriesCalls = 0

      popStore.getState().updateTabTitle('tab-local-0', 'Claude Code — Popout Keyed')
      await vi.advanceTimersByTimeAsync(200)
      await popFlush()

      expect(popPatchEntriesCalls).toBe(1)
      expect(readLayoutFallbackCounter('renderer_save.keyed_write_declined')).toBe(0)
      expect(readLayoutFallbackCounter('renderer_save.whole_host_split')).toBe(0)
      expect(readLayoutFallbackCounter('renderer_save.whole_snapshot_persist')).toBe(0)
      expect(readLayoutFallbackCounter('renderer_save.partition_index_rebuild')).toBe(0)
      expect(readLayoutFallbackCounter('renderer_save.view_record_loader_fallback')).toBe(0)

      // Secondary pop-out focus change stays on keyed path with 0 whole-host splits.
      popStore.setState({
        activeWorktreeId: localWts[0]!,
        activeWorkspaceKey: worktreeWorkspaceKey(localWts[0]!),
        activeWorkspaceExecutionHostId: LOCAL_EXECUTION_HOST_ID
      })
      await vi.advanceTimersByTimeAsync(200)
      await popFlush()
      expect(readLayoutFallbackCounter('renderer_save.keyed_write_declined')).toBe(0)
      expect(readLayoutFallbackCounter('renderer_save.whole_host_split')).toBe(0)
    } finally {
      unsubPop()
    }
  })

  it('matches full whole-split oracle across local/SSH focus, visit recency, tab focus, and secondary selection writes', async () => {
    const prevOracle = process.env[LAYOUT_CACHE_ORACLE_ENV]
    process.env[LAYOUT_CACHE_ORACLE_ENV] = '1'
    try {
      const localRepo = {
        ...TEST_REPO,
        id: 'repo-local',
        executionHostId: 'local' as const
      }
      const sshRepo = {
        ...TEST_REPO,
        id: 'repo-ssh',
        connectionId: 'target-1',
        executionHostId: 'ssh:target-1' as const
      }
      const localWt0 = makeWorktree({
        id: 'repo-local::/wt-0',
        repoId: 'repo-local',
        path: '/wt-0'
      })
      const localWt1 = makeWorktree({
        id: 'repo-local::/wt-1',
        repoId: 'repo-local',
        path: '/wt-1'
      })
      const sshWt0 = makeWorktree({
        id: 'repo-ssh::/wt-0',
        repoId: 'repo-ssh',
        path: '/wt-0',
        hostId: 'ssh:target-1'
      })

      const store = createTestStore()
      seedStore(store, {
        repos: [localRepo, sshRepo],
        worktreesByRepo: { 'repo-local': [localWt0, localWt1], 'repo-ssh': [sshWt0] },
        activeRepoId: 'repo-local',
        activeWorktreeId: localWt0.id,
        activeWorkspaceKey: worktreeWorkspaceKey(localWt0.id),
        activeWorkspaceExecutionHostId: LOCAL_EXECUTION_HOST_ID,
        lastVisitedAtByWorktreeId: {
          [localWt0.id]: 1_700_000_000_000,
          [`ssh:target-1|${sshWt0.id}`]: 1_700_000_000_001
        },
        activeTabIdByWorktree: { [localWt0.id]: 't0', [localWt1.id]: 't1', [sshWt0.id]: 'ts0' },
        activeTabTypeByWorktree: {
          [localWt0.id]: 'terminal',
          [localWt1.id]: 'terminal',
          [sshWt0.id]: 'terminal'
        },
        tabsByWorktree: {
          [localWt0.id]: [
            {
              id: 't0',
              ptyId: null,
              worktreeId: localWt0.id,
              title: 'T0',
              customTitle: null,
              color: null,
              sortOrder: 0,
              createdAt: 1
            }
          ],
          [localWt1.id]: [
            {
              id: 't1',
              ptyId: null,
              worktreeId: localWt1.id,
              title: 'T1',
              customTitle: null,
              color: null,
              sortOrder: 0,
              createdAt: 2
            }
          ],
          [sshWt0.id]: [
            {
              id: 'ts0',
              ptyId: null,
              worktreeId: sshWt0.id,
              title: 'TS0',
              customTitle: null,
              color: null,
              sortOrder: 0,
              createdAt: 3
            }
          ]
        },
        workspaceSessionReady: true,
        hydrationSucceeded: true
      })

      const acknowledged = new AcknowledgedWorkspaceSessionEntries()
      let flushNow: () => Promise<void> = async () => {}
      const unsub = subscribeWorkspaceSessionHostWrites({
        store,
        api: createNoopSessionApi(),
        acknowledged,
        debounceMs: 150,
        onReady: (controls) => {
          flushNow = controls.flushNow
        }
      })
      try {
        await vi.advanceTimersByTimeAsync(200)
        await flushNow()
        resetLayoutFallbackCounters()

        // 1. Local focus + visit recency
        store.setState({
          activeWorktreeId: localWt1.id,
          activeWorkspaceKey: worktreeWorkspaceKey(localWt1.id),
          activeTabId: 't1'
        })
        store
          .getState()
          .markWorktreeVisited(localWt1.id, 1_700_000_000_100, LOCAL_EXECUTION_HOST_ID)
        await vi.advanceTimersByTimeAsync(200)
        await flushNow()

        // 2. Remote SSH focus + host-qualified visit recency
        store.setState({
          activeRepoId: 'repo-ssh',
          activeWorktreeId: sshWt0.id,
          activeWorkspaceKey: worktreeWorkspaceKey(sshWt0.id),
          activeWorkspaceExecutionHostId: 'ssh:target-1',
          activeTabId: 'ts0'
        })
        store.getState().markWorktreeVisited(sshWt0.id, 1_700_000_000_200, 'ssh:target-1')
        await vi.advanceTimersByTimeAsync(200)
        await flushNow()

        // 2b. Switch back to local (exemption-free oracle proves SSH partition receives zero focus drift).
        store.setState({
          activeRepoId: 'repo-local',
          activeWorktreeId: localWt0.id,
          activeWorkspaceKey: worktreeWorkspaceKey(localWt0.id),
          activeWorkspaceExecutionHostId: LOCAL_EXECUTION_HOST_ID,
          activeTabId: 't0'
        })
        store
          .getState()
          .markWorktreeVisited(localWt0.id, 1_700_000_000_300, LOCAL_EXECUTION_HOST_ID)
        await vi.advanceTimersByTimeAsync(200)
        await flushNow()

        // 3. Keyed activeTabIdByWorktree + activeTabTypeByWorktree update
        const cur = store.getState()
        store.setState({
          activeTabIdByWorktree: linkRecordWrite(
            { ...cur.activeTabIdByWorktree, [localWt1.id]: null },
            cur.activeTabIdByWorktree,
            [localWt1.id]
          ),
          activeTabTypeByWorktree: linkRecordWrite(
            { ...cur.activeTabTypeByWorktree, [localWt1.id]: 'browser' as const },
            cur.activeTabTypeByWorktree,
            [localWt1.id]
          )
        })
        await vi.advanceTimersByTimeAsync(200)
        await flushNow()

        expect(readLayoutFallbackCounter('renderer_save.keyed_write_declined')).toBe(0)
        expect(readLayoutFallbackCounter('renderer_save.whole_host_split')).toBe(0)
      } finally {
        unsub()
      }
    } finally {
      if (prevOracle === undefined) {
        delete process.env[LAYOUT_CACHE_ORACLE_ENV]
      } else {
        process.env[LAYOUT_CACHE_ORACLE_ENV] = prevOracle
      }
    }
  })

  it('bounds legitimate renderer save fallback triggers', async () => {
    const store = createTestStore()
    seedJinjingRendererStore(store, profile)
    const acknowledged = new AcknowledgedWorkspaceSessionEntries()
    let flushNow: () => Promise<void> = async () => {}

    const unsub = subscribeWorkspaceSessionHostWrites({
      store,
      api: createNoopSessionApi(),
      acknowledged,
      debounceMs: 150,
      onReady: (controls) => {
        flushNow = controls.flushNow
      }
    })
    try {
      await vi.advanceTimersByTimeAsync(200)
      await flushNow()

      // 1. Missing windowLayoutCopies baseline -> keyed_write_declined (1) + whole_host_split (1)
      resetLayoutFallbackCounters()
      forgetWindowLayoutCopies()
      store.getState().updateTabTitle('tab-local-0', 'Claude Code — After Forget')
      await vi.advanceTimersByTimeAsync(200)
      await flushNow()
      expect(readLayoutFallbackCounter('renderer_save.keyed_write_declined')).toBe(1)
      expect(readLayoutFallbackCounter('renderer_save.whole_host_split')).toBe(1)

      // 2. Repo catalog change -> host_routing_rebuild (1)
      resetLayoutFallbackCounters()
      const currentRepos = store.getState().repos
      store.setState({
        repos: [
          ...currentRepos,
          {
            ...currentRepos[0]!,
            id: 'repo-added',
            path: '/work/repo-added',
            displayName: 'repo-added'
          }
        ]
      })
      await vi.advanceTimersByTimeAsync(200)
      await flushNow()
      expect(readLayoutFallbackCounter('renderer_save.host_routing_rebuild')).toBe(1)
    } finally {
      unsub()
    }

    // 3. Direct PartitionSaveIndex dirty rebuild -> partition_index_rebuild (1)
    resetLayoutFallbackCounters()
    const localSession = profile.sessionsByHost.get(LOCAL_EXECUTION_HOST_ID)!
    const index = new PartitionSaveIndex()
    index.ensureBuilt(localSession)
    expect(readLayoutFallbackCounter('renderer_save.partition_index_rebuild')).toBe(1)

    // 4. patchWithMainOwnedView with layout field -> whole_field_view_build (1) + window_view_record.whole_loader_load (1)
    resetLayoutFallbackCounters()
    patchWithMainOwnedView(LOCAL_EXECUTION_HOST_ID, {
      tabsByWorktree: localSession.tabsByWorktree
    })
    expect(readLayoutFallbackCounter('renderer_save.whole_field_view_build')).toBe(1)
    expect(readLayoutFallbackCounter('window_view_record.whole_loader_load')).toBe(1)

    // 5. entriesWithMainOwnedView with whole layout field in patch.fields -> view_record_whole_workspaces (1)
    resetLayoutFallbackCounters()
    entriesWithMainOwnedView(
      LOCAL_EXECUTION_HOST_ID,
      { tabGroups: localSession.tabGroups },
      { fields: { tabGroups: localSession.tabGroups }, entries: {} }
    )
    expect(readLayoutFallbackCounter('renderer_save.view_record_whole_workspaces')).toBe(1)

    // 6. entriesWithMainOwnedView on session with legacy tombstones -> view_record_loader_fallback (1)
    resetLayoutFallbackCounters()
    const ws0 = localWts[0]!
    const tombstoneSlice: WorkspaceSessionState = {
      ...localSession,
      terminalSurfaceTombstonesByPaneKey: {
        'tab-legacy:leaf-legacy': {
          worktreeId: ws0,
          parentTabId: 'tab-legacy',
          leafId: 'leaf-legacy',
          ptyId: 'pty-legacy',
          incarnationId: 'inc-legacy',
          retiredAt: 1_700_000_000_000
        }
      }
    }
    entriesWithMainOwnedView(LOCAL_EXECUTION_HOST_ID, tombstoneSlice, {
      fields: {},
      entries: {
        tabsByWorktree: {
          set: { [ws0]: tombstoneSlice.tabsByWorktree[ws0]! },
          remove: []
        }
      }
    })
    expect(readLayoutFallbackCounter('renderer_save.view_record_loader_fallback')).toBe(1)

    // 7. Whole-snapshot persist (quit / phone terminal close / project-move pause) -> 1 whole_snapshot_persist
    resetLayoutFallbackCounters()
    buildWorkspaceSessionHostSnapshots(localSession, store.getState())
    expect(readLayoutFallbackCounter('renderer_save.whole_snapshot_persist')).toBe(1)
  })

  it('tracks renderer frame store patch and pane-tree redraw full scans at Jinjing scale', () => {
    const store = createTestStore()
    seedJinjingRendererStore(store, profile)
    const ws = localWts[0]!
    const tabId = 'tab-local-0'
    const groupId = 'grp-local-0'
    const leafId = 'leaf-local-0'

    const baseLayout: PublishedWorkspaceLayout = {
      worktreeId: ws,
      tabs: [
        {
          id: tabId,
          entityId: tabId,
          kind: 'terminal',
          executionHostId: LOCAL_EXECUTION_HOST_ID,
          customTitle: 'Renamed Frame Title',
          color: null,
          createdAt: 1_700_000_000_000,
          terminal: {
            root: { type: 'leaf', leafId },
            panes: [{ leafId, title: 'Renamed Frame Title' }]
          }
        }
      ],
      groups: [{ id: groupId, tabIds: [tabId] }],
      groupLayout: { type: 'leaf', groupId },
      editorFiles: [],
      browserTabs: []
    }

    const emptyFacts = {
      scrollback: {},
      terminalRows: {},
      tabLabels: {},
      browserTabs: {},
      localOnlyScrollbackByTabId: {},
      browserPagesByWorkspace: {}
    }
    const emptyView = {
      activeRepoId: null,
      activeWorktreeId: null,
      activeTabId: null,
      groups: {},
      lastFocusedAt: {},
      panes: {},
      editorDrafts: {}
    }

    // 1. Steady-state rename/update frame patch -> 0 full scans
    resetLayoutFallbackCounters()
    const state = store.getState()
    const renameSlices = buildLayoutFrameSlices({
      layouts: { [ws]: baseLayout },
      facts: emptyFacts,
      view: emptyView
    })
    buildLayoutFrameStorePatch(state, renameSlices, [ws])
    expect(readLayoutFallbackCounter('renderer_frame.shown_outside_full_scan')).toBe(0)
    expect(readLayoutFallbackCounter('renderer_frame.unframed_entities_full_scan')).toBe(0)

    // 2. Finding (R2 req 4): closing a terminal tab drops it from framed workspace -> triggers
    // shownOutside full scan twice (frame-terminal-rows.ts:148 and frame-dropped-terminal-tab-records.ts:83).
    const closedSlices = buildLayoutFrameSlices({
      layouts: {},
      facts: emptyFacts,
      view: emptyView
    })
    buildLayoutFrameStorePatch(state, closedSlices, [ws])
    expect(readLayoutFallbackCounter('renderer_frame.shown_outside_full_scan')).toBe(2)

    // 3. Closing an editor file drops it from framed workspace -> triggers getUnframedEntities full scan
    resetLayoutFallbackCounters()
    const openFile = makeOpenFile({
      id: 'file-1',
      filePath: '/work/repo-0/wt-0/a.ts',
      worktreeId: ws
    })
    store.setState({
      openFiles: [openFile],
      unifiedTabsByWorktree: {
        ...store.getState().unifiedTabsByWorktree,
        [ws]: [
          ...store.getState().unifiedTabsByWorktree[ws]!,
          {
            id: 'ed-tab-1',
            entityId: 'file-1',
            contentType: 'editor',
            label: 'a.ts',
            groupId,
            worktreeId: ws,
            sortOrder: 1,
            createdAt: 1_700_000_000_001,
            customLabel: null,
            color: null
          }
        ]
      }
    })
    buildLayoutFrameStorePatch(store.getState(), renameSlices, [ws])
    expect(readLayoutFallbackCounter('renderer_frame.unframed_entities_full_scan')).toBe(1)

    // 4. Incremental workspace frame build stays at 0 full_build_whole_store;
    // newly drawn / startup / reopened workspace (`fullBuilt`) triggers 1 full_build_whole_store.
    resetLayoutFallbackCounters()
    const cache = { [ws]: baseLayout }
    const emptyHolds = {
      held: { isTabHeld: () => false, isGroupLayoutHeld: () => false },
      keepsTerminalLayout: () => false,
      newRowFields: () => ({}),
      hidesHosted: 'everyHosted' as const
    }
    layoutFrameFlushPatch(
      store.getState(),
      cache,
      { fullBuilt: [], workspaceBuilt: [ws], rebound: [] },
      emptyHolds
    )
    expect(readLayoutFallbackCounter('renderer_frame.full_build_whole_store')).toBe(0)

    layoutFrameFlushPatch(
      store.getState(),
      cache,
      { fullBuilt: [ws], workspaceBuilt: [], rebound: [] },
      emptyHolds
    )
    expect(readLayoutFallbackCounter('renderer_frame.full_build_whole_store')).toBe(1)

    // 5. Releasing a held pane tree scans all cached workspaces -> 1 pane_tree_redraw_full_scan
    resetLayoutFallbackCounters()
    const frameSync = openWorkspaceLayoutFrameSync(store, {
      target: { kind: 'local' },
      draws: () => () => true
    })
    try {
      frameSync.start()
      const release = holdTabPaneTree(tabId)
      release()
      expect(readLayoutFallbackCounter('renderer_frame.pane_tree_redraw_full_scan')).toBe(1)
    } finally {
      frameSync.close()
    }
  })
})
