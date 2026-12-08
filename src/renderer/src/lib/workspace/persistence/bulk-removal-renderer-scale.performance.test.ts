// Perf contract (scale-round2 cluster 1, renderer): bulk 55-worktree deletion and repo removal
// stay incremental at Jinjing scale (3,925 worktrees, 366 repos, 8 partitions) with 0 host routing
// rebuilds, 0 partition index rebuilds, 0 frame outside full scans, and full-recompute oracle parity.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createTestStore, seedStore } from '@/store/testing/app-store-test-fixture'
import { buildLayoutFrameStorePatch } from '@/store/workspace-layout/frames/workspace-layout-frame-store-patch'
import { buildLayoutFrameSlices } from '@/store/workspace-layout/frames/workspace-layout-frame-slices'
import { applyRemoveWorktreeSuccessState } from '@/store/slices/worktrees/teardown/remove-worktree-store-cleanup'
import { removeWorktreeLayout } from '@/store/slices/tabs/worktree-layout-lifecycle'
import { removeWorktreeVisitEntries } from '@/lib/workspace/activation/worktree-visit-recency'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import { MAIN_WINDOW_KEY } from '../../../../../shared/window-ownership/window-claims'
import {
  buildJinjingScaleProfile,
  JINJING_HOST_IDS
} from '../../../../../shared/workspace-layout/jinjing-scale.test-fixture'
import { LAYOUT_CACHE_ORACLE_ENV } from '../../../../../shared/workspace-layout/layout-cache-oracle-diff'
import {
  readLayoutFallbackCounter,
  resetLayoutFallbackCounters
} from '../../../../../shared/workspace-layout/layout-fallback-counters'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../../shared/workspace-layout/layout-owner-switch'
import { worktreeWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import { AcknowledgedWorkspaceSessionEntries } from './workspace-session-acknowledged-entries'
import { forgetWindowLayoutCopies } from './main-owned-session-saves'
import { setWindowOwnership } from './main-owned-session-write-dedup.test-fixture'
import type { SessionApi } from './workspace-session-host-persistence'
import { subscribeWorkspaceSessionHostWrites } from './workspace-session-host-write-subscriber'

function createNoopSessionApi(): SessionApi {
  return {
    get: async () => ({
      activeRepoId: null,
      activeWorktreeId: null,
      activeTabId: null,
      tabsByWorktree: {},
      terminalLayoutsByTabId: {}
    }),
    patch: async () => {},
    patchEntries: async () => ({ status: 'applied' })
  }
}

describe.runIf(ORCA_LAYOUT_OWNER_IS_MAIN)('Cluster 1 renderer bulk removal scale contract', () => {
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

  it('keeps bulk 55-worktree deletion and repo removal incremental at 0 routing/frame fallbacks with oracle parity', async () => {
    const prevOracle = process.env[LAYOUT_CACHE_ORACLE_ENV]
    process.env[LAYOUT_CACHE_ORACLE_ENV] = '1'
    const store = createTestStore()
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
    const firstLocal = localWts[0]!
    seedStore(store, {
      repos: [...profile.repos],
      worktreesByRepo: profile.worktreesByRepo,
      activeRepoId: profile.repos[0]!.id,
      activeWorktreeId: firstLocal,
      activeWorkspaceKey: worktreeWorkspaceKey(firstLocal),
      activeWorkspaceExecutionHostId: LOCAL_EXECUTION_HOST_ID,
      activeTabId: tabsByWorktree[firstLocal]?.[0]?.id ?? null,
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
      const emptySlices = buildLayoutFrameSlices({
        layouts: {},
        facts: {
          scrollback: {},
          terminalRows: {},
          tabLabels: {},
          browserTabs: {},
          localOnlyScrollbackByTabId: {},
          browserPagesByWorkspace: {}
        },
        view: {
          activeRepoId: null,
          activeWorktreeId: null,
          activeTabId: null,
          groups: {},
          lastFocusedAt: {},
          panes: {},
          editorDrafts: {}
        }
      })
      store.setState(buildLayoutFrameStorePatch(store.getState(), emptySlices, [firstLocal]))
      await vi.advanceTimersByTimeAsync(200)
      await flushNow()

      resetLayoutFallbackCounters()

      // 1. Bulk 55-worktree deletion via applyRemoveWorktreeSuccessState.
      for (const wt of localWts.slice(10, 65)) {
        const tabs = store.getState().tabsByWorktree[wt] ?? []
        applyRemoveWorktreeSuccessState(
          store.setState,
          wt,
          new Set(tabs.map((t) => t.id)),
          LOCAL_EXECUTION_HOST_ID
        )
        store.setState(buildLayoutFrameStorePatch(store.getState(), emptySlices, [wt]))
      }
      await vi.advanceTimersByTimeAsync(200)
      await flushNow()

      // 2. Repo removal with freshly cloned surviving repo objects (simulating an IPC catalog push).
      const removedRepo = profile.repos.find(
        (repo) => (store.getState().worktreesByRepo[repo.id]?.length ?? 0) > 1
      )!
      const removedWts = store.getState().worktreesByRepo[removedRepo.id] ?? []
      const removedWtIds = new Set(removedWts.map((w) => w.id))
      const removedTabIds = new Set<string>()
      for (const wtId of removedWtIds) {
        for (const tab of store.getState().tabsByWorktree[wtId] ?? []) {
          removedTabIds.add(tab.id)
        }
      }
      store.setState((s) => {
        const nextWorktreesByRepo = { ...s.worktreesByRepo }
        delete nextWorktreesByRepo[removedRepo.id]
        return {
          repos: s.repos.filter((r) => r.id !== removedRepo.id).map((r) => ({ ...r })),
          worktreesByRepo: nextWorktreesByRepo,
          ...removeWorktreeLayout(s, {
            worktreeIds: removedWtIds,
            tabIds: removedTabIds,
            activeFileCleared: false
          }),
          lastVisitedAtByWorktreeId: removeWorktreeVisitEntries(
            s.lastVisitedAtByWorktreeId,
            removedWtIds,
            LOCAL_EXECUTION_HOST_ID
          )
        }
      })
      store.setState(buildLayoutFrameStorePatch(store.getState(), emptySlices, [...removedWtIds]))
      await vi.advanceTimersByTimeAsync(200)
      await flushNow()

      expect(readLayoutFallbackCounter('renderer_save.host_routing_rebuild')).toBe(0)
      expect(readLayoutFallbackCounter('renderer_save.keyed_write_declined')).toBe(0)
      expect(readLayoutFallbackCounter('renderer_save.whole_host_split')).toBeLessThanOrEqual(2)
      expect(readLayoutFallbackCounter('renderer_save.partition_index_rebuild')).toBe(0)
      expect(readLayoutFallbackCounter('renderer_frame.shown_outside_full_scan')).toBe(0)

      // 3. Reordering worktrees within a repo must fall back cleanly to preserve Map insertion order parity.
      const reorderedRepo = profile.repos.find(
        (repo) => (store.getState().worktreesByRepo[repo.id]?.length ?? 0) >= 2
      )!
      store.setState((s) => ({
        worktreesByRepo: {
          ...s.worktreesByRepo,
          [reorderedRepo.id]: (s.worktreesByRepo[reorderedRepo.id] ?? []).toReversed()
        }
      }))
      await vi.advanceTimersByTimeAsync(200)
      await flushNow()
      expect(readLayoutFallbackCounter('renderer_save.host_routing_rebuild')).toBe(1)
    } finally {
      unsub()
      if (prevOracle === undefined) {
        delete process.env[LAYOUT_CACHE_ORACLE_ENV]
      } else {
        process.env[LAYOUT_CACHE_ORACLE_ENV] = prevOracle
      }
    }
  })
})
