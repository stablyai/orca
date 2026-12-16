import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import {
  getDefaultSettings,
  getDefaultWorkspaceSession
} from '../../../../shared/orca-profiles/constants'
import type { RuntimeMobileSessionTabsSnapshot } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import {
  LAYOUT_CACHE_ORACLE_ENV,
  LayoutCacheOracleError
} from '../../../../shared/workspace-layout/layout-cache-oracle-diff'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import * as incrementalWindowGraphLeaves from '../../session-graph/incremental-window-graph-leaves'
import * as incrementalWindowGraphOracle from '../../session-graph/incremental-window-graph-oracle'
import { setupLayoutOwnerRuntime } from '../layout/orca-runtime-layout-owner-start-fixture'
import { composedGraphDeltaOf } from './incremental-main-surface-composer'
import { MainSurfacePublisher } from './main-terminal-surface-publisher'
import type { BoundTerminal } from './terminal-surface-index'
import { WorkspaceLayoutStream } from './workspace-layout-stream'

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
})

function makeUuid(prefix: string, index: number): string {
  const hex = index.toString(16).padStart(12, '0')
  return `${prefix}-0000-4000-8000-${hex}`
}

function seedBoundSession(count: number): {
  session: WorkspaceSessionState
  worktreeOf: (i: number) => string
  tabOf: (i: number) => string
  leafOf: (i: number) => string
  ptyOf: (i: number) => string
} {
  const worktreeOf = (i: number) => `repo-1::/tmp/graph-walk-wt-${i}`
  const tabOf = (i: number) => makeUuid('10000000', i + 1)
  const leafOf = (i: number) => makeUuid('20000000', i + 1)
  const ptyOf = (i: number) => `pty-local-${i}`

  const session: WorkspaceSessionState = {
    ...getDefaultWorkspaceSession(),
    tabsByWorktree: {},
    terminalLayoutsByTabId: {},
    terminalPtyIncarnationsByPaneKey: {}
  }
  for (let i = 0; i < count; i++) {
    const wt = worktreeOf(i)
    const tabId = tabOf(i)
    const leafId = leafOf(i)
    const ptyId = ptyOf(i)
    session.tabsByWorktree[wt] = [
      {
        id: tabId,
        worktreeId: wt,
        title: `Shell ${i}`,
        customTitle: null,
        color: null,
        ptyId,
        sortOrder: 0,
        createdAt: i + 1
      }
    ]
    session.terminalLayoutsByTabId[tabId] = {
      root: { type: 'leaf', leafId },
      activeLeafId: leafId,
      expandedLeafId: null,
      ptyIdsByLeafId: { [leafId]: ptyId }
    }
    session.terminalPtyIncarnationsByPaneKey![`${tabId}:${leafId}`] = `inc-${i}`
  }
  return { session, worktreeOf, tabOf, leafOf, ptyOf }
}

function createPublisherHarness(count: number) {
  let { session, worktreeOf, tabOf, leafOf, ptyOf } = seedBoundSession(count)
  const registeredMap = new Map<string, BoundTerminal>()
  const exitedSet = new Set<string>()
  const heldRows = new Map<string, RuntimeMobileSessionTabsSnapshot>()
  const ptyStateListeners = new Set<(ptyId: string | null) => void>()
  const sessionListeners = new Set<(hostId: ExecutionHostId | null) => void>()

  let exitReads = 0
  let registeredReads = 0
  const resetReadCounts = (): void => {
    exitReads = 0
    registeredReads = 0
  }

  const emptySession: WorkspaceSessionState = {
    activeRepoId: null,
    activeWorktreeId: null,
    activeTabId: null,
    tabsByWorktree: {},
    terminalLayoutsByTabId: {}
  }
  const fakeStore = {
    getWorkspaceSessionHostIds: (): ExecutionHostId[] => [LOCAL_EXECUTION_HOST_ID],
    getSettings: () => getDefaultSettings('/tmp'),
    getWorkspaceSession: (hostId?: ExecutionHostId): WorkspaceSessionState =>
      !hostId || hostId === LOCAL_EXECUTION_HOST_ID ? session : emptySession,
    onWorkspaceSessionWritten: (listener: (hostId: ExecutionHostId | null) => void) => {
      sessionListeners.add(listener)
      return () => {
        sessionListeners.delete(listener)
      }
    }
  }
  const stream = new WorkspaceLayoutStream({
    store: () => fakeStore,
    homeHostId: () => LOCAL_EXECUTION_HOST_ID,
    liveTitle: () => null
  })
  const publisher = new MainSurfacePublisher({
    store: () => fakeStore,
    reads: () => stream,
    homeHostId: () => LOCAL_EXECUTION_HOST_ID,
    registered: (ptyId) => {
      registeredReads += 1
      return registeredMap.get(ptyId) ?? null
    },
    exited: (ptyId) => {
      exitReads += 1
      return exitedSet.has(ptyId)
    },
    onPtyStateChanged: (listener) => {
      ptyStateListeners.add(listener)
      return () => void ptyStateListeners.delete(listener)
    },
    paneStartFact: () => null,
    readyGraphPublisher: () => 1,
    publish: () => {},
    heldRows: () => heldRows,
    replaceHeldRows: (worktreeId, next) => {
      const prev = heldRows.get(worktreeId)
      heldRows.set(worktreeId, next)
      return prev !== next
    },
    fenceRows: (rows) => rows,
    viewOf: () => null,
    publicationEpoch: () => 'epoch-1',
    worktreeInstanceId: () => undefined,
    runtimePageIds: () => new Set(),
    livePage: () => ({ certificateFailure: null }),
    keepsRuntimePage: () => false
  })

  return {
    worktreeOf,
    tabOf,
    leafOf,
    ptyOf,
    registeredMap,
    exitedSet,
    publisher,
    emitPtyState: (ptyId: string | null) => {
      for (const listener of ptyStateListeners) {
        listener(ptyId)
      }
    },
    updateTabTitles: (updates: readonly [number, string][]) => {
      const nextTabsByWorktree = { ...session.tabsByWorktree }
      for (const [index, title] of updates) {
        const wt = worktreeOf(index)
        nextTabsByWorktree[wt] = [{ ...nextTabsByWorktree[wt]![0]!, title }]
      }
      session = { ...session, tabsByWorktree: nextTabsByWorktree }
      for (const listener of sessionListeners) {
        listener(LOCAL_EXECUTION_HOST_ID)
      }
    },
    getReadCounts: () => ({ exitReads, registeredReads }),
    resetReadCounts
  }
}

describe('incremental graph compose and install walk scoping', () => {
  it('avoids walking all bound panes on unchanged graphs, single title updates, multi-share replacements, and targeted PTY/mount changes', () => {
    vi.stubEnv(LAYOUT_CACHE_ORACLE_ENV, '0')
    const COUNT = 120
    const h = createPublisherHarness(COUNT)
    for (let i = 0; i < 40; i++) {
      h.registeredMap.set(h.ptyOf(i), { worktreeId: h.worktreeOf(i), incarnationId: `inc-${i}` })
    }

    // 1. Initial full composition reads all 120 bound panes.
    const mounted0 = {
      tabId: h.tabOf(0),
      leafId: h.leafOf(0),
      paneRuntimeId: 10,
      paneTitle: 'Initial title'
    }
    const first = h.publisher.withMainSurfaces(1, {
      tabs: [],
      leaves: [],
      mountedLeaves: [mounted0]
    })
    expect(composedGraphDeltaOf(first)?.incremental).toBe(false)
    expect(h.getReadCounts()).toEqual({ exitReads: COUNT, registeredReads: COUNT })

    // 2. Second identical composition performs zero exit/registration reads.
    h.resetReadCounts()
    const unchanged = h.publisher.withMainSurfaces(1, {
      tabs: [],
      leaves: [],
      mountedLeaves: [{ ...mounted0 }]
    })
    const unchangedDelta = composedGraphDeltaOf(unchanged)
    expect(unchangedDelta?.incremental).toBe(true)
    expect(unchangedDelta?.upsertLeaves).toHaveLength(0)
    expect(h.getReadCounts()).toEqual({ exitReads: 0, registeredReads: 0 })

    // 3. Single mounted pane title change touches only that one leaf.
    h.resetReadCounts()
    const titleUpdate = h.publisher.withMainSurfaces(1, {
      tabs: [],
      leaves: [],
      mountedLeaves: [{ ...mounted0, paneTitle: '⠋ Working step 1' }]
    })
    const titleDelta = composedGraphDeltaOf(titleUpdate)
    expect(titleDelta?.incremental).toBe(true)
    expect(titleDelta?.upsertLeaves).toHaveLength(1)
    expect(titleDelta?.upsertLeaves[0]?.paneTitle).toBe('⠋ Working step 1')
    expect(h.getReadCounts()).toEqual({ exitReads: 1, registeredReads: 1 })

    // 4. Single-share layout title replacement touches only that one leaf.
    h.updateTabTitles([[5, 'Updated tab 5']])
    h.resetReadCounts()
    const singleShare = h.publisher.withMainSurfaces(1, {
      tabs: [],
      leaves: [],
      mountedLeaves: [{ ...mounted0, paneTitle: '⠋ Working step 1' }]
    })
    const singleShareDelta = composedGraphDeltaOf(singleShare)
    expect(singleShareDelta?.incremental).toBe(true)
    expect(singleShareDelta?.upsertLeaves).toHaveLength(1)
    expect(h.getReadCounts()).toEqual({ exitReads: 1, registeredReads: 1 })

    // 5. Multi-share replacement (two workspaces in one reload) stays incremental and touches only those two leaves.
    h.updateTabTitles([
      [6, 'Updated tab 6'],
      [7, 'Updated tab 7']
    ])
    h.resetReadCounts()
    const multiShare = h.publisher.withMainSurfaces(1, {
      tabs: [],
      leaves: [],
      mountedLeaves: [{ ...mounted0, paneTitle: '⠋ Working step 1' }]
    })
    const multiShareDelta = composedGraphDeltaOf(multiShare)
    expect(multiShareDelta?.incremental).toBe(true)
    expect(multiShareDelta?.upsertLeaves).toHaveLength(2)
    expect(h.getReadCounts()).toEqual({ exitReads: 2, registeredReads: 2 })

    // 6. Targeted PTY registration, incarnation mismatch, and certified exit each touch only that single PTY's leaf.
    h.registeredMap.set(h.ptyOf(50), { worktreeId: h.worktreeOf(50), incarnationId: 'inc-50' })
    h.emitPtyState(h.ptyOf(50))
    h.resetReadCounts()
    const afterRegister = h.publisher.withMainSurfaces(1, { tabs: [], leaves: [] }, true)
    expect(composedGraphDeltaOf(afterRegister)?.incremental).toBe(true)
    expect(composedGraphDeltaOf(afterRegister)?.upsertLeaves.map((l) => l.ptyId)).toEqual([
      h.ptyOf(50)
    ])
    expect(h.getReadCounts()).toEqual({ exitReads: 1, registeredReads: 1 })

    h.registeredMap.set(h.ptyOf(50), { worktreeId: h.worktreeOf(50), incarnationId: 'inc-stale' })
    h.emitPtyState(h.ptyOf(50))
    h.resetReadCounts()
    const afterIncarnation = h.publisher.withMainSurfaces(1, { tabs: [], leaves: [] }, true)
    expect(composedGraphDeltaOf(afterIncarnation)?.upsertLeaves.map((l) => l.ptyId)).toEqual([null])
    expect(h.getReadCounts()).toEqual({ exitReads: 1, registeredReads: 1 })

    h.exitedSet.add(h.ptyOf(0))
    h.emitPtyState(h.ptyOf(0))
    h.resetReadCounts()
    const afterExit = h.publisher.withMainSurfaces(1, { tabs: [], leaves: [] }, true)
    expect(composedGraphDeltaOf(afterExit)?.upsertLeaves).toHaveLength(1)
    expect(composedGraphDeltaOf(afterExit)?.upsertLeaves[0]?.ptyId).toBeNull()
    expect(h.getReadCounts()).toEqual({ exitReads: 1, registeredReads: 0 })

    // 7. Remounting to window 2 and dropping window 1 touches only the affected mounted key.
    h.resetReadCounts()
    const remount = h.publisher.withMainSurfaces(2, {
      tabs: [],
      leaves: [],
      mountedLeaves: [{ ...mounted0, paneRuntimeId: 22, paneTitle: 'Window 2' }]
    })
    expect(composedGraphDeltaOf(remount)?.upsertLeaves[0]?.paneRuntimeId).toBe(22)
    expect(h.getReadCounts()).toEqual({ exitReads: 1, registeredReads: 0 })

    h.publisher.dropWindow(1)
    h.resetReadCounts()
    const afterDrop = h.publisher.withMainSurfaces(2, { tabs: [], leaves: [] }, true)
    expect(composedGraphDeltaOf(afterDrop)?.upsertLeaves).toHaveLength(0)
    expect(h.getReadCounts()).toEqual({ exitReads: 0, registeredReads: 0 })
  })

  it('matches full recompute under ORCA_LAYOUT_CACHE_ORACLE across unchanged, title, multi-share, registration, exit, and remount updates', async () => {
    vi.stubEnv(LAYOUT_CACHE_ORACLE_ENV, '1')
    const h = createPublisherHarness(32)
    for (let i = 0; i < 10; i++) {
      h.registeredMap.set(h.ptyOf(i), { worktreeId: h.worktreeOf(i), incarnationId: `inc-${i}` })
    }
    const mounted0 = { tabId: h.tabOf(0), leafId: h.leafOf(0), paneRuntimeId: 10, paneTitle: 'v0' }
    h.publisher.withMainSurfaces(1, { tabs: [], leaves: [], mountedLeaves: [mounted0] })
    h.publisher.refreshOwnedRows()
    h.publisher.withMainSurfaces(1, { tabs: [], leaves: [], mountedLeaves: [{ ...mounted0 }] })
    h.publisher.withMainSurfaces(1, {
      tabs: [],
      leaves: [],
      mountedLeaves: [{ ...mounted0, paneTitle: 'v1' }]
    })

    h.updateTabTitles([
      [3, 'Tab 3'],
      [4, 'Tab 4']
    ])
    const multi = h.publisher.withMainSurfaces(1, {
      tabs: [],
      leaves: [],
      mountedLeaves: [{ ...mounted0, paneTitle: 'v1' }]
    })
    expect(composedGraphDeltaOf(multi)?.incremental).toBe(true)

    h.registeredMap.set(h.ptyOf(15), { worktreeId: h.worktreeOf(15), incarnationId: 'inc-15' })
    h.emitPtyState(h.ptyOf(15))
    h.publisher.withMainSurfaces(1, { tabs: [], leaves: [] }, true)

    h.exitedSet.add(h.ptyOf(0))
    h.emitPtyState(h.ptyOf(0))
    h.publisher.withMainSurfaces(1, { tabs: [], leaves: [] }, true)

    h.publisher.withMainSurfaces(2, {
      tabs: [],
      leaves: [],
      mountedLeaves: [{ ...mounted0, paneRuntimeId: 22, paneTitle: 'w2' }]
    })
    h.publisher.dropWindow(1)
    h.publisher.withMainSurfaces(2, { tabs: [], leaves: [] }, true)
    await new Promise((resolve) => setTimeout(resolve, 0))
  })

  it('keeps incremental window-graph install identical to a full walk under ORCA_LAYOUT_CACHE_ORACLE across exit, remount, registration, and authority switch', async () => {
    vi.stubEnv(LAYOUT_CACHE_ORACLE_ENV, '1')
    const COUNT = 32
    const { session, worktreeOf, tabOf, leafOf, ptyOf } = seedBoundSession(COUNT)
    const { runtime, store } = setupLayoutOwnerRuntime()
    Object.assign(store, { getWorkspaceSessionHostIds: () => [LOCAL_EXECUTION_HOST_ID] })
    runtime.attachWindow(1)
    runtime.attachWindow(2)
    store.setWorkspaceSession(session)
    const boundLeafCount = (): number => {
      let bound = 0
      for (let i = 0; i < COUNT; i++) {
        if (runtime.leafRecord(tabOf(i), leafOf(i))?.ptyId) {
          bound += 1
        }
      }
      return bound
    }

    // Initial full install starts main surfaces, then register 12 live PTYs incrementally.
    await runtime.syncWindowGraph(1, {
      tabs: [],
      leaves: [],
      rendererGeneration: 'gen-1',
      mountedLeaves: [{ tabId: tabOf(0), leafId: leafOf(0), paneRuntimeId: 10, paneTitle: 't0' }]
    })
    for (let i = 0; i < 12; i++) {
      runtime.registerPty(ptyOf(i), worktreeOf(i), null, {
        tabId: tabOf(i),
        leafId: leafOf(i),
        incarnationId: `inc-${i}`
      })
    }
    expect(boundLeafCount()).toBe(12)

    // Unchanged sync + single title change (oracle checks every skipped bound leaf and leavesByPtyId).
    await runtime.syncWindowGraph(1, {
      tabs: [],
      leaves: [],
      rendererGeneration: 'gen-1',
      mountedLeaves: [{ tabId: tabOf(0), leafId: leafOf(0), paneRuntimeId: 10, paneTitle: 't0' }]
    })
    await runtime.syncWindowGraph(1, {
      tabs: [],
      leaves: [],
      rendererGeneration: 'gen-1',
      mountedLeaves: [
        { tabId: tabOf(0), leafId: leafOf(0), paneRuntimeId: 10, paneTitle: '⠋ agent step' }
      ]
    })
    expect(runtime.leafRecord(tabOf(0), leafOf(0))?.paneTitle).toBe('⠋ agent step')

    // New PTY registration incrementally adds that PTY to the installed graph.
    runtime.registerPty(ptyOf(20), worktreeOf(20), null, {
      tabId: tabOf(20),
      leafId: leafOf(20),
      incarnationId: 'inc-20'
    })
    expect(runtime.leafRecord(tabOf(20), leafOf(20))?.ptyId).toBe(ptyOf(20))
    expect(boundLeafCount()).toBe(13)

    // Real exit drops the exited PTY without disturbing the other 12.
    await runtime.onPtyExit(ptyOf(1), 0, 'inc-1', { hostExitConfirmed: true })
    await runtime.syncWindowGraph(1, {
      tabs: [],
      leaves: [],
      rendererGeneration: 'gen-1',
      mountedLeaves: [
        { tabId: tabOf(0), leafId: leafOf(0), paneRuntimeId: 10, paneTitle: '⠋ agent step' }
      ]
    })
    expect(runtime.leafRecord(tabOf(1), leafOf(1))?.ptyId).toBeUndefined()
    expect(boundLeafCount()).toBe(12)

    // Remount into window 2 while window 1 is still authoritative, then close window 1 so authority moves to window 2.
    expect(runtime.getStatus().authoritativeWindowId).toBe(1)
    await runtime.syncWindowGraph(2, {
      tabs: [],
      leaves: [],
      rendererGeneration: 'gen-2',
      mountedLeaves: [
        { tabId: tabOf(0), leafId: leafOf(0), paneRuntimeId: 99, paneTitle: 'remounted' }
      ]
    })
    expect(runtime.getStatus().authoritativeWindowId).toBe(1)

    const collectSpy = vi.spyOn(incrementalWindowGraphLeaves, 'collectIncrementalCandidateLeaves')
    const oracleSpy = vi.spyOn(
      incrementalWindowGraphOracle,
      'verifyIncrementalInstallAgainstFullWalk'
    )
    runtime.markGraphUnavailable(1)
    expect(runtime.getStatus().authoritativeWindowId).toBe(2)
    expect(collectSpy).toHaveBeenCalled()
    expect(collectSpy.mock.calls.some((call) => call[5] === null)).toBe(true)
    expect(oracleSpy).toHaveBeenCalled()
    expect(runtime.leafRecord(tabOf(0), leafOf(0))?.paneRuntimeId).toBe(99)
    expect(boundLeafCount()).toBe(12)
  })

  it('clears provisionally retained PTYs when live controller or reload retention ends, and catches skipped drift in the oracle', async () => {
    vi.stubEnv(LAYOUT_CACHE_ORACLE_ENV, '1')
    const { session, worktreeOf, tabOf, leafOf, ptyOf } = seedBoundSession(8)
    const { runtime, store } = setupLayoutOwnerRuntime()
    Object.assign(store, { getWorkspaceSessionHostIds: () => [LOCAL_EXECUTION_HOST_ID] })
    const livePtys = new Set<string>([ptyOf(0)])
    runtime.setPtyController({
      write: () => true,
      kill: () => true,
      getForegroundProcess: async () => null,
      hasPty: (ptyId) => livePtys.has(ptyId)
    })
    runtime.attachWindow(1)
    let currentSession = session
    store.setWorkspaceSession(currentSession)

    const replaceSavedBinding = (index: number, nextPtyId: string): void => {
      const tabId = tabOf(index)
      const leafId = leafOf(index)
      const prevLayout = currentSession.terminalLayoutsByTabId[tabId]!
      currentSession = {
        ...currentSession,
        terminalLayoutsByTabId: {
          ...currentSession.terminalLayoutsByTabId,
          [tabId]: {
            ...prevLayout,
            ptyIdsByLeafId: { ...prevLayout.ptyIdsByLeafId, [leafId]: nextPtyId }
          }
        }
      }
      store.setWorkspaceSession(currentSession)
    }

    const baseMounts = [
      { tabId: tabOf(0), leafId: leafOf(0), paneRuntimeId: 10, paneTitle: 'p0' },
      { tabId: tabOf(1), leafId: leafOf(1), paneRuntimeId: 11, paneTitle: 'p1' }
    ]

    await runtime.syncWindowGraph(1, {
      tabs: [],
      leaves: [],
      rendererGeneration: 'gen-1',
      mountedLeaves: baseMounts
    })
    runtime.registerPty(ptyOf(0), worktreeOf(0), null, {
      tabId: tabOf(0),
      leafId: leafOf(0),
      incarnationId: 'inc-0'
    })
    runtime.registerPty(ptyOf(1), worktreeOf(1), null, {
      tabId: tabOf(1),
      leafId: leafOf(1),
      incarnationId: 'inc-1'
    })
    expect(runtime.leafRecord(tabOf(0), leafOf(0))).toMatchObject({
      ptyId: ptyOf(0),
      connected: true,
      writable: true
    })

    // Case 1: replace saved binding A with unregistered B while hasPty(A) is true -> provisionally retains A.
    replaceSavedBinding(0, 'pty-local-unregistered-b')
    await runtime.syncWindowGraph(1, {
      tabs: [],
      leaves: [],
      rendererGeneration: 'gen-1',
      mountedLeaves: baseMounts
    })
    const retainedLeaf = runtime.leafRecord(tabOf(0), leafOf(0))!
    expect(retainedLeaf).toMatchObject({
      ptyId: ptyOf(0),
      connected: true,
      writable: true
    })

    // Prove the install oracle would catch this exact leaf if incremental install skipped it after hasPty(A) became false.
    livePtys.delete(ptyOf(0))
    const key0 = `${tabOf(0)}::${leafOf(0)}`
    const composedNullLeaf = {
      worktreeId: worktreeOf(0),
      tabId: tabOf(0),
      leafId: leafOf(0),
      paneRuntimeId: 10,
      ptyId: null,
      paneTitle: 'p0'
    }
    const staleLeaves = new Map([[key0, retainedLeaf]])
    const staleByPty = new Map([[ptyOf(0), [retainedLeaf]]])
    expect(() =>
      incrementalWindowGraphOracle.verifyIncrementalInstallAgainstFullWalk({
        graphDelta: {
          fromToken: null,
          toToken: Symbol('tok'),
          incremental: true,
          mainWorktreeIds: new Set([worktreeOf(0)]),
          upsertTabs: [],
          removedTabIds: [],
          tabsOrderChanged: false,
          singleWorkspaceTabScope: undefined,
          canonicalTabs: [],
          getCanonicalTabs: () => [],
          upsertLeaves: [],
          removedLeafKeys: [],
          leavesOrderChanged: false,
          singleWorkspaceLeafScope: undefined,
          canonicalLeaves: [],
          getCanonicalLeaves: () => [],
          boundComposedLeaves: new Map(),
          getComposedLeaf: (k) => (k === key0 ? composedNullLeaf : undefined)
        },
        candidateLeaves: new Map(),
        removedLeafKeySet: new Set(),
        leavesAfter: staleLeaves,
        actualLeavesByPtyId: staleByPty,
        ptysById: new Map(),
        owns: () => true,
        graphLeafConnected: (ptyId) => ptyId !== null,
        isLeafRemountingLivePty: () => false,
        getIncomingPtyIds: () => new Set(),
        getLeafKey: (t, l) => `${t}::${l}`,
        graphSyncedAt: 999
      })
    ).toThrow(LayoutCacheOracleError)

    // Now sync with hasPty(A) false and identical mounts three times: A must clear immediately.
    for (let i = 0; i < 3; i++) {
      await runtime.syncWindowGraph(1, {
        tabs: [],
        leaves: [],
        rendererGeneration: 'gen-1',
        mountedLeaves: baseMounts
      })
      expect(runtime.leafRecord(tabOf(0), leafOf(0))).toMatchObject({
        ptyId: null,
        connected: false,
        writable: false
      })
    }

    // Case 2: replace saved binding A2 with unregistered B2 during renderer reload -> retained during reload, cleared on subsequent syncs.
    runtime.markRendererReloading(1)
    replaceSavedBinding(1, 'pty-local-unregistered-b2')
    await runtime.syncWindowGraph(1, {
      tabs: [],
      leaves: [],
      rendererGeneration: 'gen-2',
      mountedLeaves: baseMounts
    })
    expect(runtime.leafRecord(tabOf(1), leafOf(1))?.ptyId).toBe(ptyOf(1))

    for (let i = 0; i < 3; i++) {
      await runtime.syncWindowGraph(1, {
        tabs: [],
        leaves: [],
        rendererGeneration: 'gen-2',
        mountedLeaves: baseMounts
      })
      expect(runtime.leafRecord(tabOf(1), leafOf(1))).toMatchObject({
        ptyId: null,
        connected: false,
        writable: false
      })
    }
  })
})
