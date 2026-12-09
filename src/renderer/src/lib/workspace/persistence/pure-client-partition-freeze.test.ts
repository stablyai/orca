// PR 4 renderer tests: frozen pure-client runtime:* hosts emit 0 IPC writes and 0 layout fallbacks
// across keyed writes (pre- and post-settlement), whole patches, quit snapshots, and offline boot hydration.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createTestStore } from '@/store/testing/app-store-test-fixture'
import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import { getDefaultWorkspaceSession } from '../../../../../shared/orca-profiles/constants'
import {
  applyWorkspaceSessionEntriesPatch,
  type WorkspaceSessionEntriesPatch,
  type WorkspaceSessionEntriesPatchResult
} from '../../../../../shared/workspace-session/workspace-session-entries-patch'
import type { WorkspaceSessionState } from '../../../../../shared/workspace-session/workspace-session-state-types'
import {
  nonZeroLayoutFallbackCounters,
  resetLayoutFallbackCounters
} from '../../../../../shared/workspace-layout/layout-fallback-counters'
import { replaceRecordEntries } from '@/store/record-transitions/keyed-record-transitions'
import {
  resetPureClientPartitionFrozenForTests,
  setPureClientPartitionFrozen
} from '../../../runtime/web-session-tabs-sync/frame-drawn/frame-drawn-server-workspace-set'
import { AcknowledgedWorkspaceSessionEntries } from './workspace-session-acknowledged-entries'
import {
  buildWorkspaceSessionHostSnapshots,
  patchWorkspaceSessionByHost,
  type SessionApi
} from './workspace-session-host-persistence'
import { fetchWorkspaceSessionWithRuntimeHostOwners } from './workspace-session-host-hydration'
import { wslMovedSessionReadApi } from '@/store/repos/wsl-moved-local-session-rows'
import { buildWorkspaceSessionPayload } from './workspace-session'
import { subscribeWorkspaceSessionHostWrites } from './workspace-session-host-write-subscriber'
import { isFrozenPureClientOnlyFieldChange } from './pure-client-frozen-field-skip'
import { forgetWindowLayoutCopies } from './main-owned-session-saves'
import {
  ALL_HOSTS,
  RUNTIME_HOSTS,
  seedMainPartitionsFromStore,
  seedMultiPartitionFleet,
  setWindowOwnership
} from './main-owned-session-write-dedup.test-fixture'

vi.mock('../../../../../shared/workspace-layout/layout-owner-switch', () => ({
  ORCA_LAYOUT_OWNER_IS_MAIN: true
}))

const DEBOUNCE_MS = 150

function createMainHarness() {
  const partitions = new Map<ExecutionHostId, WorkspaceSessionState>()
  const hostsCalled: ExecutionHostId[] = []
  const getPartition = (hostId: ExecutionHostId): WorkspaceSessionState => {
    let state = partitions.get(hostId)
    if (!state) {
      state = getDefaultWorkspaceSession()
      partitions.set(hostId, state)
    }
    return state
  }
  const api: SessionApi = {
    get: async (hostId) => getPartition(hostId ?? LOCAL_EXECUTION_HOST_ID),
    patch: async (_args, hostId) => {
      hostsCalled.push(hostId ?? LOCAL_EXECUTION_HOST_ID)
    },
    patchEntries: async (
      args: WorkspaceSessionEntriesPatch,
      hostId?: ExecutionHostId
    ): Promise<WorkspaceSessionEntriesPatchResult> => {
      const target = hostId ?? LOCAL_EXECUTION_HOST_ID
      hostsCalled.push(target)
      const stored = getPartition(target)
      const patch = applyWorkspaceSessionEntriesPatch(stored, args)
      partitions.set(target, { ...stored, ...patch })
      return { status: 'applied' }
    }
  }
  return { api, partitions, hostsCalled }
}

describe('PR 4: renderer pure-client partition freeze', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    forgetWindowLayoutCopies()
    resetPureClientPartitionFrozenForTests()
    resetLayoutFallbackCounters()
    setWindowOwnership({ windowKey: 'main', windowKind: 'main' })
  })

  afterEach(() => {
    vi.useRealTimers()
    forgetWindowLayoutCopies()
    resetPureClientPartitionFrozenForTests()
    resetLayoutFallbackCounters()
  })

  it('skips frozen pure-client runtime:* hosts on keyed writes, whole patches, and quit snapshots with 0 writes and 0 fallbacks', async () => {
    const store = createTestStore()
    const { sampleWorktreeByHost } = seedMultiPartitionFleet(store, 4)
    const harness = createMainHarness()
    seedMainPartitionsFromStore(store, harness.partitions, ALL_HOSTS)
    const acknowledged = new AcknowledgedWorkspaceSessionEntries()
    const controlsRef: { runHydration: ((apply: () => void) => void) | null } = {
      runHydration: null
    }
    const unsubscribe = subscribeWorkspaceSessionHostWrites({
      store,
      api: harness.api,
      acknowledged,
      debounceMs: DEBOUNCE_MS,
      onReady: (controls) => {
        controlsRef.runHydration = controls.runHydration
      }
    })
    // Settle initial hydration baseline before measuring steady-state pure-client updates.
    controlsRef.runHydration?.(() => {})
    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS + 10)

    const pureHost = RUNTIME_HOSTS[0]!
    const pureEnvId = pureHost.slice('runtime:'.length)
    const legacyHost = RUNTIME_HOSTS[1]!
    const pureWt = sampleWorktreeByHost.get(pureHost)![0]!
    const legacyWt = sampleWorktreeByHost.get(legacyHost)![0]!
    const localWt = sampleWorktreeByHost.get(LOCAL_EXECUTION_HOST_ID)![0]!

    try {
      // Freeze ONLY pureHost (even BEFORE keyed settlement has run!).
      setPureClientPartitionFrozen(pureEnvId, true)
      resetLayoutFallbackCounters()
      harness.hostsCalled.length = 0

      // 1. Keyed title, structural tab, layout spread, and active/visit spread updates on frozen pureHost -> 0 IPC calls and 0 fallbacks!
      const pureTabs = store.getState().tabsByWorktree[pureWt]!
      const pureTab = pureTabs[0]!
      const pureLayout = store.getState().terminalLayoutsByTabId[pureTab.id]!
      store.setState({
        tabsByWorktree: replaceRecordEntries(store.getState().tabsByWorktree, [
          [pureWt, [{ ...pureTab, title: 'Pure Frame Tick 1' }, ...pureTabs.slice(1)]]
        ])
      })
      await vi.advanceTimersByTimeAsync(DEBOUNCE_MS + 10)
      store.setState({
        terminalLayoutsByTabId: {
          ...store.getState().terminalLayoutsByTabId,
          [pureTab.id]: { ...pureLayout, expandedLeafId: pureLayout.activeLeafId }
        },
        activeTabIdByWorktree: {
          ...store.getState().activeTabIdByWorktree,
          [pureWt]: pureTabs[1]?.id ?? pureTab.id
        },
        lastVisitedAtByWorktreeId: {
          ...store.getState().lastVisitedAtByWorktreeId,
          [pureWt]: Date.now()
        }
      })
      await vi.advanceTimersByTimeAsync(DEBOUNCE_MS + 10)

      expect(harness.hostsCalled).toEqual([])
      expect(nonZeroLayoutFallbackCounters()).toEqual({})

      // 2. Interleaved local edit still writes cleanly to local, never pureHost.
      const localTab = store.getState().tabsByWorktree[localWt]![0]!
      store.setState({
        tabsByWorktree: replaceRecordEntries(store.getState().tabsByWorktree, [
          [localWt, [{ ...localTab, title: 'Local Edit 1' }]]
        ])
      })
      await vi.advanceTimersByTimeAsync(DEBOUNCE_MS + 10)
      expect(harness.hostsCalled).toContain(LOCAL_EXECUTION_HOST_ID)
      expect(harness.hostsCalled).not.toContain(pureHost)

      // 3. After settlement, repeated pureHost updates STILL emit 0 IPC calls and 0 fallbacks (oracle verified).
      resetLayoutFallbackCounters()
      harness.hostsCalled.length = 0
      store.setState({
        tabsByWorktree: replaceRecordEntries(store.getState().tabsByWorktree, [
          [pureWt, [{ ...pureTab, title: 'Pure Frame Tick 2' }]]
        ])
      })
      await vi.advanceTimersByTimeAsync(DEBOUNCE_MS + 10)
      expect(harness.hostsCalled).toEqual([])
      expect(nonZeroLayoutFallbackCounters()).toEqual({})

      // 4. Legacy (non-frozen) runtime host still writes normally!
      const legacyTab = store.getState().tabsByWorktree[legacyWt]![0]!
      store.setState({
        tabsByWorktree: replaceRecordEntries(store.getState().tabsByWorktree, [
          [legacyWt, [{ ...legacyTab, title: 'Legacy Mirror Tick' }]]
        ])
      })
      await vi.advanceTimersByTimeAsync(DEBOUNCE_MS + 10)
      expect(harness.hostsCalled).toContain(legacyHost)
      expect(harness.hostsCalled).not.toContain(pureHost)

      // 5. When all runtime hosts are frozen, non-view whole patches (e.g. tabGroupLayouts) skip whole_host_split with 0 fallbacks!
      for (const host of RUNTIME_HOSTS) {
        setPureClientPartitionFrozen(host.slice('runtime:'.length), true)
      }
      resetLayoutFallbackCounters()
      harness.hostsCalled.length = 0
      await patchWorkspaceSessionByHost(
        harness.api,
        { tabGroupLayouts: {} },
        store.getState(),
        acknowledged
      ).written
      expect(harness.hostsCalled).toEqual([])
      expect(nonZeroLayoutFallbackCounters()).toEqual({})

      // 6. Quit snapshots omit frozen pure-client partitions completely.
      const { snapshots } = buildWorkspaceSessionHostSnapshots(
        buildWorkspaceSessionPayload(store.getState()),
        store.getState(),
        false
      )
      const snapshotHosts = snapshots.map((s) => s.hostId ?? LOCAL_EXECUTION_HOST_ID)
      expect(snapshotHosts).toContain(LOCAL_EXECUTION_HOST_ID)
      for (const host of RUNTIME_HOSTS) {
        expect(snapshotHosts).not.toContain(host)
      }
    } finally {
      unsubscribe()
    }
  })

  it('hydrates offline frozen pure-client hosts from listPureClientFrozen on boot and loads their display-only last-seen session', async () => {
    const offlineEnv = 'env-offline-4'
    const offlineHost = toRuntimeExecutionHostId(offlineEnv)
    const offlineWs = 'repo-off::/srv/off-1'
    const lastSeenSession: WorkspaceSessionState = {
      ...getDefaultWorkspaceSession(),
      tabsByWorktree: {
        [offlineWs]: [
          {
            id: 'tab-off-1',
            ptyId: null,
            worktreeId: offlineWs,
            title: 'Offline Last Seen',
            customTitle: null,
            color: null,
            sortOrder: 0,
            createdAt: 1
          }
        ]
      }
    }
    const readHosts: (ExecutionHostId | undefined)[] = []
    const result = await fetchWorkspaceSessionWithRuntimeHostOwners(
      wslMovedSessionReadApi([], {
        get: async (hostId) => {
          readHosts.push(hostId)
          return hostId === offlineHost ? lastSeenSession : getDefaultWorkspaceSession()
        },
        listPureClientFrozen: async () => [offlineEnv]
      }),
      []
    )
    expect(readHosts).toContain(offlineHost)
    expect(result.session.tabsByWorktree[offlineWs]).toHaveLength(1)
    expect(result.session.tabsByWorktree[offlineWs]?.[0]?.title).toBe('Offline Last Seen')
  })

  it('S5: caches tabId -> worktreeId per tabsByWorktree identity so ByTabId changes never rescan every tab', () => {
    const store = createTestStore()
    const { sampleWorktreeByHost } = seedMultiPartitionFleet(store, 20)
    const pureHost = RUNTIME_HOSTS[0]!
    const pureEnvId = pureHost.slice('runtime:'.length)
    setPureClientPartitionFrozen(pureEnvId, true)

    const pureWt = sampleWorktreeByHost.get(pureHost)![0]!
    const localWt = sampleWorktreeByHost.get(LOCAL_EXECUTION_HOST_ID)![0]!
    const pureTabId = store.getState().tabsByWorktree[pureWt]![0]!.id
    const localTabId = store.getState().tabsByWorktree[localWt]![0]!.id

    // Define per-worktree getters counting bucket reads without using Proxy/Reflect.get.
    let bucketReads = 0
    const rawTabs = store.getState().tabsByWorktree
    const countedTabs: typeof rawTabs = {}
    for (const [worktreeId, tabs] of Object.entries(rawTabs)) {
      Object.defineProperty(countedTabs, worktreeId, {
        enumerable: true,
        get: () => {
          bucketReads += 1
          return tabs
        }
      })
    }
    const totalWorktrees = Object.keys(rawTabs).length
    const prevLayouts = store.getState().terminalLayoutsByTabId
    const nextPureLayouts = {
      ...prevLayouts,
      [pureTabId]: {
        ...prevLayouts[pureTabId]!,
        expandedLeafId: prevLayouts[pureTabId]!.activeLeafId
      }
    }
    const nextLocalLayouts = {
      ...prevLayouts,
      [localTabId]: {
        ...prevLayouts[localTabId]!,
        expandedLeafId: prevLayouts[localTabId]!.activeLeafId
      }
    }

    // First lookup indexes countedTabs once (O(totalWorktrees)); 10 subsequent lookups hit the WeakMap cache (0 reads!).
    expect(
      isFrozenPureClientOnlyFieldChange({
        field: 'terminalLayoutsByTabId',
        prevFields: { terminalLayoutsByTabId: prevLayouts },
        nextFields: { terminalLayoutsByTabId: nextPureLayouts },
        prevTabsSource: countedTabs,
        tabsSource: countedTabs,
        prevUnifiedTabsSource: null,
        unifiedTabsSource: store.getState().unifiedTabsByWorktree,
        state: store.getState()
      })
    ).toBe(true)
    expect(bucketReads).toBe(totalWorktrees)

    const readsAfterIndex = bucketReads
    for (let i = 0; i < 10; i += 1) {
      expect(
        isFrozenPureClientOnlyFieldChange({
          field: 'terminalLayoutsByTabId',
          prevFields: { terminalLayoutsByTabId: prevLayouts },
          nextFields: { terminalLayoutsByTabId: i % 2 === 0 ? nextPureLayouts : nextLocalLayouts },
          prevTabsSource: countedTabs,
          tabsSource: countedTabs,
          prevUnifiedTabsSource: null,
          unifiedTabsSource: store.getState().unifiedTabsByWorktree,
          state: store.getState()
        })
      ).toBe(i % 2 === 0)
    }
    expect(bucketReads).toBe(readsAfterIndex)
  })

  it('S6: forces a full session save for the unfrozen host on downgrade so edits made while frozen write back', async () => {
    const store = createTestStore()
    const { sampleWorktreeByHost } = seedMultiPartitionFleet(store, 2)
    const harness = createMainHarness()
    seedMainPartitionsFromStore(store, harness.partitions, ALL_HOSTS)
    const acknowledged = new AcknowledgedWorkspaceSessionEntries()
    const controlsRef: { runHydration: ((apply: () => void) => void) | null } = {
      runHydration: null
    }
    const unsubscribe = subscribeWorkspaceSessionHostWrites({
      store,
      api: harness.api,
      acknowledged,
      debounceMs: DEBOUNCE_MS,
      onReady: (controls) => {
        controlsRef.runHydration = controls.runHydration
      }
    })
    controlsRef.runHydration?.(() => {})
    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS + 10)

    const pureHost = RUNTIME_HOSTS[0]!
    const pureEnvId = pureHost.slice('runtime:'.length)
    const pureWt = sampleWorktreeByHost.get(pureHost)![0]!
    try {
      // Freeze pureHost, then mutate its state while frozen (0 writes emitted, subscriber `prev` advances).
      setPureClientPartitionFrozen(pureEnvId, true)
      harness.hostsCalled.length = 0
      const pureTabs = store.getState().tabsByWorktree[pureWt]!
      store.setState({
        tabsByWorktree: replaceRecordEntries(store.getState().tabsByWorktree, [
          [pureWt, [{ ...pureTabs[0]!, title: 'Edited While Frozen' }, ...pureTabs.slice(1)]]
        ])
      })
      await vi.advanceTimersByTimeAsync(DEBOUNCE_MS + 10)
      expect(harness.hostsCalled).toEqual([])

      // Downgrade / unfreeze -> subscriber MUST immediately flush pureHost's current state back to runtime:*!
      setPureClientPartitionFrozen(pureEnvId, false)
      await vi.advanceTimersByTimeAsync(DEBOUNCE_MS + 10)
      expect(harness.hostsCalled).toContain(pureHost)
      expect(harness.partitions.get(pureHost)?.tabsByWorktree?.[pureWt]?.[0]?.title).toBe(
        'Edited While Frozen'
      )
    } finally {
      unsubscribe()
    }
  })
})
