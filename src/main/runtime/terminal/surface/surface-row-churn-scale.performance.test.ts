// Perf contract (scale-audit Flow 3 — surface/row/graph/partition churn across 7 flows):
// 1. MainOwnedSessionRows must NOT re-project hundreds of persisted-but-inactive browser workspaces
//    on unrelated layout writes (only workspaces with live browser guests/runtime pages).
// 2. createMainRowExternalChangeReader must NOT invalidate all 3,925 workspaces on key-preserving
//    worktreeMeta writes (sortOrder/unread/displayName) that leave instanceId unchanged.
// 3. placeUnshownLiveTerminals must skip paneBoundPtyIds for ineligible PTYs and scan at most once
//    when no placement awaits.
// 4. composeMainTerminalSurfaces + LeafRecordReuse.reuseUnchangedUnbound must reuse parked unbound
//    leaves in O(1) without rebuilding records.

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import {
  getDefaultPersistedState,
  getDefaultSettings,
  getDefaultWorkspaceSession
} from '../../../../shared/orca-profiles/constants'
import type { WorktreeMeta } from '../../../../shared/worktree/meta-types'
import type {
  RuntimeMountedLeaf,
  RuntimeSyncWindowGraph
} from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import { Store } from '../../../persistence/loading-store/store'
import {
  closeTestStores,
  createSqliteTestStore,
  makeRepo
} from '../../../persistence/persistence-test-harness'
import { hostWorktreeTarget } from '../../../../shared/worktree/host-qualified-identity'
import type {
  StateWriteOptions,
  WorktreeMetaWriteListener
} from '../../../persistence/loading-store/profile-writing/write-scheduling'
import { loadWorkspaceLayoutWithoutReport } from '../../../../shared/workspace-layout/persistence/workspace-layout-load'
import { nameBasedLoadContext } from '../../../../shared/workspace-layout/persistence/workspace-layout-minted-ids'
import {
  addTerminal,
  key,
  leaf
} from '../../../persistence/terminal-topology/pane-admission/pane-admission-slice.test-fixture'
import { MobileSessionSnapshotsByWorktree } from '../../session-tabs/publication/mobile-session-snapshots-by-worktree'
import { WorkspaceViewReports } from '../../view-facts/workspace-view-reports'
import { placeUnshownLiveTerminals } from '../adoption/unshown-live-terminal-placement'
import { LeafRecordReuse } from '../../session-graph/unchanged-leaf-record'
import * as syncLeafRecord from '../../session-graph/sync-leaf-record'
import { isMainLayoutCacheOracleEnabled } from './layout-cache-oracle-gate'
import { readSavedPartition } from './saved-partition-layout-cache'
import { composeMainTerminalSurfaces } from './main-terminal-surface-compose'
import { createMainRowExternalChangeReader, MainOwnedSessionRows } from './main-owned-session-rows'
import { TerminalSurfaceIndex, type MainTerminalSurfaces } from './terminal-surface-index'
import { WorkspaceLayoutStream } from './workspace-layout-stream'

vi.mock('../../../../shared/workspace-layout/layout-owner-switch', () => ({
  ORCA_LAYOUT_OWNER_IS_MAIN: true
}))

describe('surface/row/graph churn scale contract (Flow 3)', () => {
  it('skips inactive browser workspaces and key-preserving worktreeMeta writes during incremental refresh', () => {
    let session: WorkspaceSessionState = {
      ...getDefaultWorkspaceSession(),
      unifiedTabs: {},
      tabGroups: {},
      tabGroupLayouts: {},
      browserTabsByWorktree: {}
    }
    const workspaceCount = 400
    for (let i = 0; i < workspaceCount; i++) {
      const wt = key(i)
      addTerminal(session, wt, `t${i}`, [leaf(i)])
      // Give every workspace a persisted (inactive) browser tab
      session.browserTabsByWorktree![wt] = [
        {
          id: `b${i}`,
          worktreeId: wt,
          url: `https://example.com/${i}`,
          title: `Saved Page ${i}`,
          loading: false,
          faviconUrl: null,
          canGoBack: false,
          canGoForward: false,
          loadError: null,
          createdAt: 1
        }
      ]
      session.unifiedTabs![wt]!.push({
        id: `b${i}`,
        entityId: `b${i}`,
        worktreeId: wt,
        contentType: 'browser',
        label: `Saved Page ${i}`,
        customLabel: null,
        color: null,
        groupId: `group-t${i}`,
        sortOrder: 1,
        createdAt: 1
      })
      session.tabGroups![wt]![0]!.tabOrder.push(`b${i}`)
    }

    const stateListeners = new Set<
      (domains?: readonly string[], options?: StateWriteOptions) => void
    >()
    const metaListeners = new Set<WorktreeMetaWriteListener>()
    const sessionListeners = new Set<
      (
        hostId: typeof LOCAL_EXECUTION_HOST_ID | null,
        workspaces?: ReadonlySet<string>,
        refs?: ReadonlySet<string>
      ) => void
    >()

    const store = {
      getWorkspaceSession: () => session,
      getWorkspaceSessionHostIds: (): ExecutionHostId[] => [LOCAL_EXECUTION_HOST_ID],
      getAllWorkspaceSessionPartitionIds: (): ExecutionHostId[] => [LOCAL_EXECUTION_HOST_ID],
      getSettings: () => ({ ...getDefaultSettings('/tmp'), tabAutoGenerateTitle: false }),
      onStateWritten: (cb: (domains?: readonly string[], options?: StateWriteOptions) => void) => {
        stateListeners.add(cb)
        return () => stateListeners.delete(cb)
      },
      onWorktreeMetaWritten: (cb: WorktreeMetaWriteListener) => {
        metaListeners.add(cb)
        return () => metaListeners.delete(cb)
      },
      onWorkspaceSessionWritten: (
        cb: (
          hostId: typeof LOCAL_EXECUTION_HOST_ID | null,
          workspaces?: ReadonlySet<string>,
          refs?: ReadonlySet<string>
        ) => void
      ) => {
        sessionListeners.add(cb)
        return () => sessionListeners.delete(cb)
      }
    }

    const stream = new WorkspaceLayoutStream({
      store: () => store,
      homeHostId: () => LOCAL_EXECUTION_HOST_ID,
      liveTitle: () => null,
      paneStartFact: () => null
    })
    const index = new TerminalSurfaceIndex({
      reads: () => stream,
      hostIds: () => [LOCAL_EXECUTION_HOST_ID],
      homeHostId: () => LOCAL_EXECUTION_HOST_ID,
      savedSession: () => session,
      cacheOwner: () => store,
      onStateWritten: (cb) => store.onStateWritten(cb),
      generatedTitlesEnabled: () => false,
      onChanged: () => {}
    })
    index.start()

    const heldRows = new MobileSessionSnapshotsByWorktree()
    const viewReports = new WorkspaceViewReports()
    viewReports.recordWindow(1, 'gen-1', {})
    let viewLookups = 0
    const externalRowChanges = createMainRowExternalChangeReader({
      store: () => store,
      viewReports,
      heldRows,
      hasHostWindow: () => true,
      rendererGeneration: () => 'gen-1'
    })
    const rows = new MainOwnedSessionRows(index, {
      store: () => store,
      reads: () => stream,
      homeHostId: () => LOCAL_EXECUTION_HOST_ID,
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
      fenceRows: (snapshot) => snapshot,
      viewOf: (worktreeId) => {
        viewLookups++
        return viewReports.viewOf(worktreeId, true)
      },
      publicationEpoch: () => 'gen-1',
      worktreeInstanceId: () => 'inst-1',
      runtimePageIds: () => new Set(),
      // Only workspace 5 has a live browser guest; the other 399 have saved/inactive browser tabs.
      livePage: (row) =>
        row.browserWorkspaceId === 'b5'
          ? { title: 'Live Docs', certificateFailure: null }
          : { certificateFailure: null },
      keepsRuntimePage: () => false,
      externalRowChanges
    })

    // Initial full seed
    expect(rows.refresh(undefined, false)).toBe(true)

    // Key-preserving worktreeMeta writes (sortOrder / unread) with unchanged instanceId
    const baseMeta: WorktreeMeta = {
      displayName: '',
      comment: '',
      linkedIssue: null,
      linkedPR: null,
      linkedLinearIssue: null,
      isUnread: false,
      isPinned: false,
      isArchived: false,
      sortOrder: 0,
      instanceId: 'inst-1',
      lastActivityAt: 0
    }
    for (let i = 0; i < 50; i++) {
      for (const cb of metaListeners) {
        cb({
          worktreeId: key(i),
          hostId: LOCAL_EXECUTION_HOST_ID,
          previous: { ...baseMeta, sortOrder: i },
          next: { ...baseMeta, sortOrder: i + 1 }
        })
      }
      for (const cb of stateListeners) {
        cb(['worktreeMeta', 'worktreeMetaByIdentity', 'worktreeIdentityAliases'], {
          preservesWorktreeMetaKeys: true
        })
      }
    }

    // Mutate only workspace 0's title
    session = {
      ...session,
      unifiedTabs: {
        ...session.unifiedTabs,
        [key(0)]: session.unifiedTabs![key(0)]!.map((t) =>
          t.id === 't0' ? { ...t, label: 'Renamed 0' } : t
        )
      }
    }
    for (const cb of sessionListeners) {
      cb(LOCAL_EXECUTION_HOST_ID, new Set([key(0)]))
    }

    viewLookups = 0
    rows.refresh(undefined, true)
    // Before fix: viewLookups === 400 (all 400 browser workspaces + global worktreeMetaVersion).
    // After fix: only workspace 0 (changed) + workspace 5 (the 1 live browser guest) = 2!
    expect(viewLookups).toBeLessThanOrEqual(4)
    index.stop()
  })

  it('publishes legacy worktreeMeta instanceId minting on get/set so rows pick up worktreeInstanceId', async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), 'orca-legacy-meta-'))
    try {
      const dataFile = join(tmpDir, 'orca-data.json')
      const state = getDefaultPersistedState(tmpDir)
      state.repos.push(makeRepo({ id: 'repo-1' }))
      const legacyGetWt = key(10)
      const legacySetWt = key(11)
      const legacyRow = {
        displayName: 'Legacy',
        comment: '',
        linkedIssue: null,
        linkedPR: null,
        linkedLinearIssue: null,
        isUnread: false,
        isPinned: false,
        isArchived: false,
        sortOrder: 0,
        lastActivityAt: 0
      } as WorktreeMeta
      state.worktreeMeta[legacyGetWt] = { ...legacyRow }
      state.worktreeMeta[legacySetWt] = { ...legacyRow }
      writeFileSync(dataFile, JSON.stringify(state))

      const store = createSqliteTestStore(Store, { dataFile })
      try {
        const viewReports = new WorkspaceViewReports()
        const heldRows = new MobileSessionSnapshotsByWorktree()
        const readExternal = createMainRowExternalChangeReader({
          store: () => store,
          viewReports,
          heldRows,
          hasHostWindow: () => true,
          rendererGeneration: () => 'gen-1'
        })

        const initial = readExternal(undefined)!
        // 1. Legacy read migration mints instanceId -> must dirty legacyGetWt specifically (no global invalidation).
        const migratedOnGet = store.getWorktreeMetaForHost(legacyGetWt, LOCAL_EXECUTION_HOST_ID)
        expect(migratedOnGet?.instanceId).toBeTruthy()
        const afterGet = readExternal(initial.cursor)!
        expect(afterGet.dirty).toEqual(new Set([legacyGetWt]))

        // 2. Legacy write migration mints instanceId -> must dirty legacySetWt specifically.
        const migratedOnSet = store.setWorktreeMeta(
          hostWorktreeTarget({ hostId: LOCAL_EXECUTION_HOST_ID, id: legacySetWt }),
          { sortOrder: 5 }
        )
        expect(migratedOnSet.instanceId).toBeTruthy()
        const afterSet = readExternal(afterGet.cursor)!
        expect(afterSet.dirty).toEqual(new Set([legacySetWt]))
      } finally {
        await closeTestStores()
      }
    } finally {
      rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it('placeUnshownLiveTerminals avoids repeated 8-partition paneBoundPtyIds scans', async () => {
    let sessionReads = 0
    const hostIds = [
      'local',
      'ssh:1',
      'ssh:2',
      'ssh:3',
      'ssh:4',
      'ssh:5',
      'ssh:6',
      'ssh:7'
    ] as const
    const emptySession = getDefaultWorkspaceSession()
    const ptys = [
      // 15 ineligible PTYs (remote or disconnected)
      ...Array.from({ length: 15 }, (_, i) => ({
        ptyId: `remote-${i}`,
        worktreeId: key(i),
        connectionId: 'ssh:1',
        connected: true,
        runtimeSessionOwned: false,
        incarnationId: null,
        tabId: null,
        paneKey: null,
        surfaceRecordedAtGraphSequence: 0
      })),
      // 5 eligible local PTYs already bound in local session
      ...Array.from({ length: 5 }, (_, i) => ({
        ptyId: `local-bound-${i}`,
        worktreeId: key(i),
        connectionId: null,
        connected: true,
        runtimeSessionOwned: false,
        incarnationId: null,
        tabId: null,
        paneKey: null,
        surfaceRecordedAtGraphSequence: 0
      }))
    ]
    const localSession: WorkspaceSessionState = {
      ...emptySession,
      tabsByWorktree: {
        [key(0)]: Array.from({ length: 5 }, (_, i) => ({
          id: `t${i}`,
          ptyId: `local-bound-${i}`,
          worktreeId: key(0),
          title: 'T',
          defaultTitle: 'T',
          customTitle: null,
          color: null,
          sortOrder: i,
          createdAt: 1
        }))
      }
    }

    await placeUnshownLiveTerminals({
      refreshInventory: async () => ({
        workspaceIds: new Set(Array.from({ length: 20 }, (_, i) => key(i)))
      }),
      ptys: () => ptys,
      isStillBinding: () => false,
      paneOf: () => ({ tabId: null, paneKey: null, recordedAtGraphSequence: 0 }),
      hostIds: () => [...hostIds],
      session: (hostId) => {
        sessionReads++
        return hostId === 'local' ? localSession : emptySession
      },
      apply: async () => {
        throw new Error('unexpected apply')
      },
      recordPane: () => {}
    })

    // Before fix: 20 PTYs * 8 partitions = 160 full-partition scans.
    // After fix: 1 scan of 8 partitions (shared across all 5 eligible PTYs, 0 for ineligible).
    expect(sessionReads).toBe(8)
  })

  it('composeMainTerminalSurfaces skips unmounted map lookups and LeafRecordReuse avoids rebuilding 7,000 parked leaves', () => {
    const leaves: MainTerminalSurfaces['leaves'] = Array.from({ length: 7_000 }, (_, i) => ({
      worktreeId: key(i % 3_500),
      tabId: `t${i}`,
      leafId: leaf(i),
      ptyId: null,
      paneRuntimeId: -1,
      paneTitle: null
    }))
    const main: MainTerminalSurfaces = {
      tabs: [],
      leaves,
      worktreeIds: new Set(Array.from({ length: 3_500 }, (_, i) => key(i))),
      paneFacts: new Map()
    }
    let mountedLookups = 0
    const rawMounted = new Map<string, RuntimeMountedLeaf>([
      [`t0::${leaf(0)}`, { tabId: 't0', leafId: leaf(0), paneRuntimeId: 42, paneTitle: 'Active' }]
    ])
    const mounted: ReadonlyMap<string, RuntimeMountedLeaf> = {
      get size() {
        return rawMounted.size
      },
      has: (k) => rawMounted.has(k),
      get: (k) => {
        mountedLookups++
        return rawMounted.get(k)
      },
      forEach: (cb, thisArg) => rawMounted.forEach(cb, thisArg),
      entries: () => rawMounted.entries(),
      keys: () => rawMounted.keys(),
      values: () => rawMounted.values(),
      [Symbol.iterator]: () => rawMounted[Symbol.iterator]()
    }
    const graph: RuntimeSyncWindowGraph = { tabs: [], leaves: [] }

    const composed1 = composeMainTerminalSurfaces(
      graph,
      main,
      () => null,
      () => false,
      mounted
    )
    const composed2 = composeMainTerminalSurfaces(
      graph,
      main,
      () => null,
      () => false,
      mounted
    )

    expect(composed1.leaves[0]?.paneRuntimeId).toBe(42)
    expect(composed1.leaves[1]?.parked).toBe(true)
    expect(composed2.leaves[1]).toBe(composed1.leaves[1])
    // Before fix: mounted.get(`${tabId}::${leafId}`) was called 14,000 times (7,000 per compose).
    // After fix: mountedTabIds skips all 6,999 unmounted tabs, calling mounted.get once per compose.
    expect(mountedLookups).toBe(2)

    const reuse = new LeafRecordReuse()
    const installed = new Map<string, ReturnType<typeof syncLeafRecord.buildSyncedLeafRecord>>()
    for (let i = 1; i < 100; i++) {
      const l = composed1.leaves[i]!
      const k = reuse.keyOf(l, (t, id) => `${t}::${id}`)
      const rec = reuse.record(k, {
        leaf: l,
        existing: undefined,
        existingPty: undefined,
        ptyId: null,
        ptyGeneration: 0,
        connected: false,
        writable: false,
        graphSyncedAt: 1
      })
      installed.set(k, rec)
    }
    reuse.settle(installed, installed)
    const buildSpy = vi.spyOn(syncLeafRecord, 'buildSyncedLeafRecord')
    try {
      for (let i = 1; i < 100; i++) {
        const l = composed2.leaves[i]!
        const k = reuse.keyOf(l, (t, id) => `${t}::${id}`)
        const existing = installed.get(k)!
        expect(reuse.isUnchangedUnbound(existing, l)).toBe(true)
        const reused = reuse.record(k, {
          leaf: l,
          existing,
          existingPty: undefined,
          ptyId: null,
          ptyGeneration: existing.ptyGeneration,
          connected: false,
          writable: false,
          graphSyncedAt: 2
        })
        expect(reused).toBe(existing)
      }
      if (!isMainLayoutCacheOracleEnabled()) {
        expect(buildSpy).not.toHaveBeenCalled()
      }
    } finally {
      buildSpy.mockRestore()
    }
  })

  it('incrementally removes deleted workspaces from saved-partition cache without whole-partition reloads', () => {
    const count = 1_500
    const tabsByWorktree: WorkspaceSessionState['tabsByWorktree'] = {}
    const terminalLayoutsByTabId: NonNullable<WorkspaceSessionState['terminalLayoutsByTabId']> = {}
    for (let i = 0; i < count; i++) {
      const ws = key(i)
      const tabId = `del-tab-${i}`
      tabsByWorktree[ws] = [
        {
          id: tabId,
          ptyId: null,
          worktreeId: ws,
          title: `T${i}`,
          customTitle: null,
          color: null,
          sortOrder: 0,
          createdAt: i + 1
        }
      ]
      terminalLayoutsByTabId[tabId] = {
        root: { type: 'leaf', leafId: leaf(i) },
        activeLeafId: leaf(i),
        expandedLeafId: null
      }
    }
    let session: WorkspaceSessionState = {
      activeRepoId: null,
      activeWorktreeId: key(0),
      activeTabId: null,
      tabsByWorktree,
      terminalLayoutsByTabId
    }
    const owner = {}
    const initial = readSavedPartition(LOCAL_EXECUTION_HOST_ID, session, owner)
    expect(initial.source).toBe('whole-load')

    let wholeReloads = 0
    for (let i = 0; i < 55; i++) {
      const ws = key(i)
      const tabId = `del-tab-${i}`
      const nextTabs = { ...session.tabsByWorktree }
      delete nextTabs[ws]
      const nextLayouts = { ...session.terminalLayoutsByTabId }
      delete nextLayouts[tabId]
      const prev = session
      session = {
        ...session,
        tabsByWorktree: nextTabs,
        terminalLayoutsByTabId: nextLayouts
      }
      const res = readSavedPartition(LOCAL_EXECUTION_HOST_ID, session, owner, {
        expectedPreviousSession: prev,
        written: new Set([ws])
      })
      if (res.source !== 'incremental-reload') {
        wholeReloads++
      }
      expect(res.changedKeys).toEqual([ws])
    }
    expect(wholeReloads).toBe(0)
    const finalLoaded = readSavedPartition(LOCAL_EXECUTION_HOST_ID, session, owner).load.loaded
    expect(Object.keys(finalLoaded.layout.workspaces)).toHaveLength(count - 55)
    expect(finalLoaded.layout.workspaces[key(0)]).toBeUndefined()
    expect(finalLoaded.layout.workspaces[key(54)]).toBeUndefined()
    expect(finalLoaded.layout.workspaces[key(55)]).toBeDefined()

    // Full-recompute oracle: verify workspace order, desktopView, and leaf-sharer reminting match loadWorkspaceLayoutWithoutReport.
    const oracleSessionBase: WorkspaceSessionState = {
      ...getDefaultWorkspaceSession(),
      activeWorktreeId: key(2),
      tabsByWorktree: {},
      terminalLayoutsByTabId: {}
    }
    const sharedLeaf = leaf(999)
    for (let i = 0; i < 8; i++) {
      const ws = key(i)
      const tabId = `ora-tab-${i}`
      oracleSessionBase.tabsByWorktree[ws] = [
        {
          id: tabId,
          ptyId: null,
          worktreeId: ws,
          title: `O${i}`,
          customTitle: null,
          color: null,
          sortOrder: 0,
          createdAt: i + 1
        }
      ]
      // w2 and w3 intentionally share `sharedLeaf` so deleting w2 must remint w3's leaf to match a fresh full load.
      const leafId = i === 2 || i === 3 ? sharedLeaf : leaf(i + 100)
      oracleSessionBase.terminalLayoutsByTabId[tabId] = {
        root: { type: 'leaf', leafId },
        activeLeafId: leafId,
        expandedLeafId: null
      }
    }
    const oracleOwner = {}
    let oraSession = oracleSessionBase
    expect(readSavedPartition(LOCAL_EXECUTION_HOST_ID, oraSession, oracleOwner).source).toBe(
      'whole-load'
    )
    const assertMatchesOracle = (
      actualSession: WorkspaceSessionState,
      res: ReturnType<typeof readSavedPartition>
    ) => {
      const expected = loadWorkspaceLayoutWithoutReport(
        LOCAL_EXECUTION_HOST_ID,
        actualSession,
        nameBasedLoadContext()
      )
      expect(JSON.stringify(res.load.loaded.layout.workspaces)).toBe(
        JSON.stringify(expected.layout.workspaces)
      )
      expect(res.load.loaded.desktopView).toEqual(expected.desktopView)
      expect(res.load.loaded.facts.tabLabels).toEqual(expected.facts.tabLabels)
      expect(res.load.loaded.facts.browserTabs).toEqual(expected.facts.browserTabs)
      expect(res.load.loaded.facts.terminalRows).toEqual(expected.facts.terminalRows)
      expect(res.load.loaded.facts.scrollback).toEqual(expected.facts.scrollback)
    }
    // Delete w2 (the original holder of sharedLeaf) and w0 (first) in separate incremental steps, then w6 & w7 together.
    for (const delSet of [[key(2)], [key(0)], [key(6), key(7)]]) {
      const prev = oraSession
      const nextTabs = { ...oraSession.tabsByWorktree }
      const nextLayouts = { ...oraSession.terminalLayoutsByTabId }
      for (const ws of delSet) {
        const tabs = nextTabs[ws] ?? []
        delete nextTabs[ws]
        for (const t of tabs) {
          delete nextLayouts[t.id]
        }
      }
      oraSession = {
        ...oraSession,
        activeWorktreeId: delSet.includes(oraSession.activeWorktreeId ?? '')
          ? null
          : oraSession.activeWorktreeId,
        tabsByWorktree: nextTabs,
        terminalLayoutsByTabId: nextLayouts
      }
      const res = readSavedPartition(LOCAL_EXECUTION_HOST_ID, oraSession, oracleOwner, {
        expectedPreviousSession: prev,
        written: new Set(delSet)
      })
      expect(res.source).toBe('incremental-reload')
      assertMatchesOracle(oraSession, res)
    }
  })
})
