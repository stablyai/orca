// Perf contract (scale-audit Flow 3 — surface/row/graph/partition churn across 7 flows):
// 1. MainOwnedSessionRows must NOT re-project hundreds of persisted-but-inactive browser workspaces
//    on unrelated layout writes (only workspaces with live browser guests/runtime pages).
// 2. createMainRowExternalChangeReader must NOT invalidate all 3,925 workspaces on key-preserving
//    worktreeMeta writes (sortOrder/unread/displayName) that leave instanceId unchanged.
// 3. placeUnshownLiveTerminals must skip paneBoundPtyIds for ineligible PTYs and scan at most once
//    when no placement awaits.
// 4. composeMainTerminalSurfaces + LeafRecordReuse.reuseUnchangedUnbound must reuse parked unbound
//    leaves in O(1) without rebuilding records.

import { describe, expect, it, vi } from 'vitest'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import {
  getDefaultSettings,
  getDefaultWorkspaceSession
} from '../../../../shared/orca-profiles/constants'
import type { WorktreeMeta } from '../../../../shared/worktree/meta-types'
import type {
  RuntimeMountedLeaf,
  RuntimeSyncWindowGraph
} from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import type {
  StateWriteOptions,
  WorktreeMetaWriteListener
} from '../../../persistence/loading-store/profile-writing/write-scheduling'
import {
  addTerminal,
  key,
  leaf
} from '../../../persistence/terminal-topology/pane-admission/pane-admission-slice.test-fixture'
import { MobileSessionSnapshotsByWorktree } from '../../session-tabs/publication/mobile-session-snapshots-by-worktree'
import { WorkspaceViewReports } from '../../view-facts/workspace-view-reports'
import { placeUnshownLiveTerminals } from '../adoption/unshown-live-terminal-placement'
import { LeafRecordReuse } from '../../session-graph/unchanged-leaf-record'
import type { buildSyncedLeafRecord } from '../../session-graph/sync-leaf-record'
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

  it('composeMainTerminalSurfaces and LeafRecordReuse reuse 7,000 parked unbound leaves cleanly', () => {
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
    const mounted = new Map<string, RuntimeMountedLeaf>([
      [`t0::${leaf(0)}`, { tabId: 't0', leafId: leaf(0), paneRuntimeId: 42, paneTitle: 'Active' }]
    ])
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

    const reuse = new LeafRecordReuse()
    const installed = new Map<string, ReturnType<typeof buildSyncedLeafRecord>>()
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
    for (let i = 1; i < 100; i++) {
      const l = composed2.leaves[i]!
      const k = reuse.keyOf(l, (t, id) => `${t}::${id}`)
      const existing = installed.get(k)!
      expect(reuse.reuseUnchangedUnbound(existing, l)).toBe(existing)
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
  })
})
