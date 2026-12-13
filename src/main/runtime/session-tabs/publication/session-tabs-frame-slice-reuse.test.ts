import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import '../../../../shared/remote-runtime/protocol/protocol-version'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { LAYOUT_CACHE_ORACLE_ENV } from '../../../../shared/workspace-layout/layout-cache-oracle-diff'
import type { AgentStatusIpcPayload } from '../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import type { RuntimeMobileSessionTabsSnapshot } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { PtyControllerInventory } from '../../terminal/lifecycle/runtime-pty-controller-contract'
import { OrcaRuntimeService } from '../../orca-runtime'
import { listSessionTabsInventory } from '../../rpc/methods/session-tabs/session-tabs-inventory'
import { windowStatusReplicaPool } from '../../session-graph/window-status-replica-pool'
import {
  canReuseSessionTabsWithSliceStamp,
  StoreWriteVersionTracker,
  type SessionTabsSliceStamp
} from './session-tabs-frame-slice-reuse'
import {
  computeSessionTabsFreshnessEntry,
  type SessionTabsFrameFreshnessDeps,
  type SessionTabsFrameSliceContext
} from './session-tabs-frame-freshness'
import { resolveValidMobileTerminalTabPaneKey } from '../../session-lifecycle/projection/mobile-terminal-tab-pane-key'

const TAB_1 = '11111111-1111-4111-8111-111111111111'
const LEAF_1 = '22222222-2222-4222-8222-222222222222'
const WT_1 = 'repo::/wt-1'
const WT_2 = 'repo::/wt-2'

beforeEach(() => {
  vi.stubEnv(LAYOUT_CACHE_ORACLE_ENV, '1')
})
afterEach(() => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

function makeTerminalSnapshot(
  worktree: string,
  overrides: Partial<RuntimeMobileSessionTabsSnapshot> = {}
): RuntimeMobileSessionTabsSnapshot {
  return {
    worktree,
    publicationEpoch: 'epoch-1',
    snapshotVersion: 1,
    activeGroupId: 'group-1',
    activeTabId: `${TAB_1}::${LEAF_1}`,
    activeTabType: 'terminal',
    tabs: [
      {
        type: 'terminal',
        id: `${TAB_1}::${LEAF_1}`,
        parentTabId: TAB_1,
        leafId: LEAF_1,
        isActive: true,
        title: 'Shell',
        ptyId: null
      }
    ],
    ...overrides
  }
}

function makeBaseStamp(overrides: Partial<SessionTabsSliceStamp> = {}): SessionTabsSliceStamp {
  return {
    graphStatus: 'ready',
    authoritativeWindowId: 1,
    rendererGeneration: 'gen-1',
    hostTerminalTheme: null,
    bots: undefined,
    teammateHomesSession: null,
    ownedWorkspaces: new Set([WT_1]),
    terminalIdentityRevision: 10,
    replicaPoolVersion: 3,
    agentStatusVersion: '0:0:0:0:0:0',
    storeWriteVersion: 1,
    structuredStoreRevision: 5,
    ...overrides
  }
}

function makeSliceContext(stamp: SessionTabsSliceStamp): SessionTabsFrameSliceContext {
  return {
    graphStatus: stamp.graphStatus,
    authoritativeWindowId: stamp.authoritativeWindowId,
    rendererGeneration: stamp.rendererGeneration,
    hostTerminalTheme: stamp.hostTerminalTheme,
    bots: stamp.bots,
    teammateHomesSession: stamp.teammateHomesSession,
    ownedWorkspaces: stamp.ownedWorkspaces,
    livePtyWorktrees: new Set(),
    hasProviderSnapshotFallback: false,
    sliceStamp: stamp,
    structuredStore: null
  }
}

function makeFreshnessDeps(
  overrides: Partial<SessionTabsFrameFreshnessDeps> = {}
): SessionTabsFrameFreshnessDeps {
  return {
    hasOwedVersion: () => false,
    deliverySource: () => 'host',
    tabs: new Map(),
    leaves: new Map(),
    ptysById: new Map(),
    getLeafKey: (tabId, leafId) => `${tabId}:${leafId}`,
    getPtyAvailability: () => null,
    getRendererStatusState: () => 'absent',
    getProviderSessionRows: () => [],
    providerRowsIncludePublicStatus: true,
    getStatusRows: () => [],
    getTrackedTitle: () => null,
    getTitleDisplayClear: () => undefined,
    isPaneResumeRetired: () => false,
    hasLiveBrowserTabs: () => false,
    getSavedWorkspaceTabs: () => undefined,
    getAcceptedRendererSnapshot: () => undefined,
    ...overrides
  }
}

class SliceReuseRuntime extends OrcaRuntimeService {
  projectedCount = 0

  protected override toMobileSessionTabsResult(snapshot: RuntimeMobileSessionTabsSnapshot) {
    this.projectedCount += 1
    return super.toMobileSessionTabsResult(snapshot)
  }

  protected override async refreshMobileSessionPtyInventory(): Promise<PtyControllerInventory> {
    return {
      livePtyIds: new Set(),
      allLivePtyIds: new Set(),
      terminalIdentityByPtyId: new Map(),
      queriedHostIds: new Set([LOCAL_EXECUTION_HOST_ID])
    }
  }

  seedWorktree(worktreeId: string, snapshot: RuntimeMobileSessionTabsSnapshot): void {
    this.storeMobileSessionSnapshot(worktreeId, snapshot)
  }
}

describe('session-tabs slice-level freshness reuse and invalidation', () => {
  it('resolveValidMobileTerminalTabPaneKey validates and formats UUID and legacy pane keys in one pass', () => {
    expect(resolveValidMobileTerminalTabPaneKey({ parentTabId: TAB_1, leafId: LEAF_1 })).toBe(
      `${TAB_1}:${LEAF_1}`
    )
    expect(resolveValidMobileTerminalTabPaneKey({ parentTabId: TAB_1, leafId: 'pane:4' })).toBe(
      `${TAB_1}:4`
    )
    expect(
      resolveValidMobileTerminalTabPaneKey({ parentTabId: 'bad:id', leafId: LEAF_1 })
    ).toBeNull()
    expect(resolveValidMobileTerminalTabPaneKey({ parentTabId: '', leafId: LEAF_1 })).toBeNull()
  })

  it('invalidates slice-stamp reuse on status, ownership, version, store, and live-browser changes', () => {
    const snapshot = makeTerminalSnapshot(WT_1)
    const baseStamp = makeBaseStamp()
    const deps = makeFreshnessDeps()
    const entry = computeSessionTabsFreshnessEntry(snapshot, makeSliceContext(baseStamp), deps)
    expect(entry?.meta).toBeDefined()
    const meta = entry!.meta!
    const reuse = (
      stamp: SessionTabsSliceStamp,
      depOverrides: Partial<SessionTabsFrameFreshnessDeps> = {},
      ctxOverrides: Partial<SessionTabsFrameSliceContext> = {}
    ) => {
      const ctx = { ...makeSliceContext(stamp), ...ctxOverrides }
      return canReuseSessionTabsWithSliceStamp(
        meta,
        snapshot,
        {
          livePtyWorktrees: ctx.livePtyWorktrees,
          hasProviderSnapshotFallback: ctx.hasProviderSnapshotFallback,
          sliceStamp: stamp
        },
        { ...deps, ...depOverrides }
      )
    }

    // Identical stamp reuses in O(1).
    expect(reuse(baseStamp)).toBe(true)

    // Unrelated workspace added to ownedWorkspaces still reuses WT_1 because WT_1 stayed owned.
    expect(reuse(makeBaseStamp({ ownedWorkspaces: new Set([WT_1, WT_2]) }))).toBe(true)

    // Ownership flip for WT_1 invalidates.
    expect(reuse(makeBaseStamp({ ownedWorkspaces: new Set([WT_2]) }))).toBe(false)

    // Status changes (hook server version or renderer replica pool version) invalidate.
    expect(reuse(makeBaseStamp({ agentStatusVersion: '1:0:0:0:0:0' }))).toBe(false)
    expect(reuse(makeBaseStamp({ replicaPoolVersion: 4 }))).toBe(false)

    // Missing agentStatusVersion (e.g. unversioned unit-test mock) disables fast-path.
    expect(reuse(makeBaseStamp({ agentStatusVersion: undefined }))).toBe(false)

    // Terminal identity revision or graph/epoch/delivery/owed/livePty changes invalidate.
    expect(reuse(makeBaseStamp({ terminalIdentityRevision: 11 }))).toBe(false)
    expect(reuse(makeBaseStamp({ rendererGeneration: 'gen-2' }))).toBe(false)
    expect(reuse(makeBaseStamp({ authoritativeWindowId: 2 }))).toBe(false)
    expect(reuse(baseStamp, { hasOwedVersion: () => true })).toBe(false)
    expect(reuse(baseStamp, { deliverySource: () => 'teammate' })).toBe(false)
    expect(reuse(baseStamp, { getAcceptedRendererSnapshot: () => ({ v: 2 }) })).toBe(false)
    expect(reuse(baseStamp, {}, { livePtyWorktrees: new Set([WT_1]) })).toBe(false)

    // Agent-session tab invalidates on structuredStoreRevision or storeWriteVersion changes.
    const chatSnap = makeTerminalSnapshot(WT_1, {
      activeTabType: 'agent-session',
      tabs: [
        {
          type: 'agent-session',
          id: 'agent-session:s1',
          sessionId: 's1',
          agent: 'claude',
          isActive: true,
          title: 'Chat'
        }
      ]
    })
    const chatEntry = computeSessionTabsFreshnessEntry(chatSnap, makeSliceContext(baseStamp), deps)
    expect(
      canReuseSessionTabsWithSliceStamp(
        chatEntry!.meta,
        chatSnap,
        { livePtyWorktrees: new Set(), hasProviderSnapshotFallback: false, sliceStamp: baseStamp },
        deps
      )
    ).toBe(true)
    expect(
      canReuseSessionTabsWithSliceStamp(
        chatEntry!.meta,
        chatSnap,
        {
          livePtyWorktrees: new Set(),
          hasProviderSnapshotFallback: false,
          sliceStamp: makeBaseStamp({ structuredStoreRevision: 6 })
        },
        deps
      )
    ).toBe(false)
    expect(
      canReuseSessionTabsWithSliceStamp(
        chatEntry!.meta,
        chatSnap,
        {
          livePtyWorktrees: new Set(),
          hasProviderSnapshotFallback: false,
          sliceStamp: makeBaseStamp({ storeWriteVersion: 2 })
        },
        deps
      )
    ).toBe(false)

    // Browser workspace invalidates when a live browser tab appears.
    const browserSnap = makeTerminalSnapshot(WT_1, {
      activeTabType: 'browser',
      tabs: [
        {
          type: 'browser',
          id: 'browser:1',
          browserWorkspaceId: WT_1,
          browserPageId: 'page-1',
          isActive: true,
          title: 'Docs',
          url: 'https://example.com',
          loading: false,
          faviconUrl: null,
          canGoBack: false,
          canGoForward: false
        }
      ]
    })
    const browserEntry = computeSessionTabsFreshnessEntry(
      browserSnap,
      makeSliceContext(baseStamp),
      deps
    )
    expect(
      canReuseSessionTabsWithSliceStamp(
        browserEntry!.meta,
        browserSnap,
        { livePtyWorktrees: new Set(), hasProviderSnapshotFallback: false, sliceStamp: baseStamp },
        deps
      )
    ).toBe(true)
    expect(
      canReuseSessionTabsWithSliceStamp(
        browserEntry!.meta,
        browserSnap,
        { livePtyWorktrees: new Set(), hasProviderSnapshotFallback: false, sliceStamp: baseStamp },
        { ...deps, hasLiveBrowserTabs: () => true }
      )
    ).toBe(false)
  })

  it('StoreWriteVersionTracker tracks writes and returns undefined for stores without onStateWritten', () => {
    const tracker = new StoreWriteVersionTracker()
    const vNull = tracker.read(null)
    expect(vNull).toBe(tracker.read(null))

    const listeners = new Set<() => void>()
    const store = {
      onStateWritten: (listener: () => void) => {
        listeners.add(listener)
        return () => {
          listeners.delete(listener)
        }
      }
    }
    const v1 = tracker.read(store)
    expect(v1).toBeTypeOf('number')
    expect(v1).not.toBe(vNull)
    for (const listener of listeners) {
      listener()
    }
    expect(tracker.read(store)).toBe(v1! + 1)
    expect(tracker.read({})).toBeUndefined()
  })

  it('reuses cached frames across inventory reads under ORCA_LAYOUT_CACHE_ORACLE=1 and invalidates on replica status changes', async () => {
    let statusVersion = 'v1'
    const hookRowsByPane = new Map<string, AgentStatusIpcPayload>()
    const makeStatusPayload = (paneKey: string): AgentStatusIpcPayload => ({
      paneKey,
      agentType: 'claude',
      state: 'working',
      prompt: '',
      connectionId: null,
      stateStartedAt: 1,
      receivedAt: 1
    })
    const runtime = new SliceReuseRuntime(null, undefined, {
      getAgentStatusReadVersion: () => statusVersion,
      getAgentProviderSessionRowsForPane: (paneKey) => {
        const row = hookRowsByPane.get(paneKey)
        return row ? [row] : []
      },
      getPublicAgentStatusSnapshotForPane: (paneKey) => {
        const row = hookRowsByPane.get(paneKey)
        return row ? [row] : []
      }
    })
    await runtime.syncWindowGraph(0, { tabs: [], leaves: [], mobileSessionTabs: [] })
    runtime.seedWorktree(WT_1, makeTerminalSnapshot(WT_1))
    runtime.seedWorktree(WT_2, makeTerminalSnapshot(WT_2))

    const first = await listSessionTabsInventory({
      runtime,
      clientId: 'client-1',
      caller: { kind: 'desktop' },
      requestId: 'req-1'
    })
    expect(first.snapshots).toHaveLength(2)
    const countAfterFirst = runtime.projectedCount

    // Second read hits slice-stamp reuse with zero re-projections and passes the oracle check.
    const second = await listSessionTabsInventory({
      runtime,
      clientId: 'client-2',
      caller: { kind: 'desktop' },
      requestId: 'req-2'
    })
    expect(second.snapshots).toHaveLength(2)
    expect(runtime.projectedCount).toBe(countAfterFirst)

    // Hook status change bumps statusVersion -> invalidates WT_1 while WT_2 still matches via full token!
    hookRowsByPane.set(`${TAB_1}:${LEAF_1}`, makeStatusPayload(`${TAB_1}:${LEAF_1}`))
    statusVersion = 'v2'
    const third = await listSessionTabsInventory({
      runtime,
      clientId: 'client-3',
      caller: { kind: 'desktop' },
      requestId: 'req-3'
    })
    expect(third.snapshots).toHaveLength(2)
    expect(runtime.projectedCount).toBeGreaterThan(countAfterFirst)

    // Replica pool version bumps on reconcileGraph / apply / dropWindow.
    const pool = windowStatusReplicaPool(runtime)
    const poolVersionBefore = pool.version
    pool.reconcileGraph(1, 'epoch-1', new Map(), new Set())
    const poolVersionAfterReconcile = pool.version
    expect(poolVersionAfterReconcile).toBeGreaterThan(poolVersionBefore)
    pool.apply(1, {
      type: 'snapshot',
      epoch: 'epoch-1',
      seq: 1,
      rows: []
    })
    expect(pool.version).toBeGreaterThan(poolVersionAfterReconcile)
  })
})
