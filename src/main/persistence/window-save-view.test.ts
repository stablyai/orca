// A window's view record must store what merging the window's whole save into main's layout stored, so dropping the
// window's layout fields loses no focus, selection, title, draft or scrollback.

import { describe, expect, it } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host/execution-host'
import {
  getDefaultSettings,
  getDefaultWorkspaceSession
} from '../../shared/orca-profiles/constants'
import { createLayoutFallbackWindowTracker } from '../../shared/workspace-layout/layout-fallback-counters'
import {
  advanceSavedPartitionForViewWrite,
  readSavedPartition
} from '../runtime/terminal/surface/saved-partition-layout-cache'
import { MainSurfacePublisher } from '../runtime/terminal/surface/main-terminal-surface-publisher'
import { WorkspaceLayoutStream } from '../runtime/terminal/surface/workspace-layout-stream'
import type { RuntimeMobileSessionTabsSnapshot } from '../../shared/remote-runtime/session-graph/runtime-session-contracts'

import { loadWorkspaceLayoutWithoutReport } from '../../shared/workspace-layout/persistence/workspace-layout-load'
import { nameBasedLoadContext } from '../../shared/workspace-layout/persistence/workspace-layout-minted-ids'
import { patchStoredSession } from '../../shared/workspace-layout/persistence/workspace-layout-record-patch'
import { saveWorkspaceLayout } from '../../shared/workspace-layout/persistence/workspace-layout-save'
import { windowViewRecordOf } from '../../shared/workspace-layout/persistence/window-view-record'
import type { WorkspaceSessionState } from '../../shared/workspace-session/workspace-session-state-types'
import type { WorkspaceSessionWriteListener } from './loading-store/workspace-sessions/workspace-session-write-listeners'
import {
  addTerminal,
  fleet,
  key,
  leaf
} from './terminal-topology/pane-admission/pane-admission-slice.test-fixture'
import { isLayoutField, windowViewPatchForMain, windowViewSaveForMain } from './window-save-view'

const host = LOCAL_EXECUTION_HOST_ID

/** The merge window saves used to get: main's layout with the window's whole view and facts. */
function mergedWindowSave(
  stored: WorkspaceSessionState,
  window: WorkspaceSessionState
): WorkspaceSessionState {
  const context = nameBasedLoadContext()
  const main = loadWorkspaceLayoutWithoutReport(host, stored, context)
  const windows = loadWorkspaceLayoutWithoutReport(host, window, context)
  const owners = { ...main.layout.legacy.terminalRowOwners }
  for (const visited of Object.keys(windows.desktopView.lastVisitedAtByWorktreeId ?? {})) {
    if (main.layout.workspaces[visited]) {
      owners[visited] = true
    }
  }
  const joined = saveWorkspaceLayout({
    layout: { ...main.layout, legacy: { ...main.layout.legacy, terminalRowOwners: owners } },
    desktopView: windows.desktopView,
    facts: windows.facts,
    carried: main.carried
  })
  return patchStoredSession(stored, saveWorkspaceLayout(main), joined)
}

function layoutOf(session: WorkspaceSessionState): Record<string, unknown> {
  const fields: Record<string, unknown> = session
  return Object.fromEntries(Object.entries(fields).filter(([field]) => isLayoutField(field)))
}

function withoutLayout(session: WorkspaceSessionState): WorkspaceSessionState {
  const fields: Record<string, unknown> = { ...session }
  for (const field of Object.keys(fields)) {
    if (isLayoutField(field)) {
      delete fields[field]
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a session copy minus its layout fields.
  return fields as WorkspaceSessionState
}

/** Edits the window's copy and names the workspaces it changed; `stored` may be set up first. */
type Edit = (window: WorkspaceSessionState, stored: WorkspaceSessionState) => string[]

const CASES: [string, Edit][] = [
  [
    'a renamed row, a focused pane and a group selection',
    (w) => {
      w.tabsByWorktree[key(3)]![0]!.title = 'renamed'
      w.terminalLayoutsByTabId.t3!.activeLeafId = leaf(3)
      w.tabGroups![key(3)]![0]!.activeTabId = 'orphan'
      return [key(3)]
    }
  ],
  [
    'scrollback saved at shutdown',
    (w) => {
      w.terminalLayoutsByTabId.t4!.buffersByLeafId = { [leaf(4)]: 'echo hi\r\nhi\r\n' }
      return [key(4)]
    }
  ],
  [
    'a tab only the window drew',
    (w) => {
      addTerminal(w, key(5), 'window-only', [leaf(700)], { groupId: 'group-t5' })
      return [key(5)]
    }
  ],
  [
    'a split row another workspace also lists',
    (w) => {
      w.tabsByWorktree[key(22)]![0]!.title = 'shared'
      w.terminalLayoutsByTabId.t22!.activeLeafId = leaf(122)
      return [key(22)]
    }
  ],
  [
    'a visit to a workspace with no rows',
    (w, stored) => {
      stored.unifiedTabs![key(41)] = []
      w.unifiedTabs![key(41)] = []
      w.lastVisitedAtByWorktreeId = { ...w.lastVisitedAtByWorktreeId, [key(41)]: 5 }
      w.terminalLayoutsByTabId.t3!.expandedLeafId = leaf(3)
      return [key(41), key(3)]
    }
  ],
  [
    'a workspace sharing a pane id',
    (w) => {
      w.tabsByWorktree[key(21)]![0]!.title = 'reminted'
      w.terminalLayoutsByTabId.t21!.buffersByLeafId = { [leaf(99)]: 'scrollback' }
      return [key(21)]
    }
  ]
]

describe('a window view record on a main-owned layout', () => {
  it.each(CASES)('stores %s as the merged window save did', (_case, edit) => {
    const stored = fleet()
    const window = structuredClone(stored)
    const workspaces = edit(window, stored)
    const expected = layoutOf(mergedWindowSave(stored, window))
    expect(expected).not.toEqual(layoutOf(stored))

    const record = windowViewRecordOf(host, window, workspaces)
    const { patch } = windowViewPatchForMain(stored, withoutLayout(window), host, record)
    expect(layoutOf({ ...stored, ...patch })).toEqual(expected)

    // A full save (session:set, shutdown) with every workspace's record stores the same.
    const all = windowViewRecordOf(host, window, null)
    const saved = windowViewSaveForMain(stored, withoutLayout(window), host, all)
    expect(layoutOf(saved)).toEqual(expected)
  })

  it('reuses the already-loaded partition on large (>64 workspace) view patches and keeps row refreshes dirty-scoped', () => {
    const prevOracle = process.env.ORCA_LAYOUT_CACHE_ORACLE
    process.env.ORCA_LAYOUT_CACHE_ORACLE = '1'
    try {
      // Build a 100-workspace fleet (> MAX_SLICED_WORKSPACES = 64) with non-terminal chat tabs.
      const stored: WorkspaceSessionState = {
        ...getDefaultWorkspaceSession(),
        unifiedTabs: {},
        tabGroups: {},
        tabGroupLayouts: {}
      }
      for (let i = 0; i < 100; i += 1) {
        const ws = key(i)
        addTerminal(stored, ws, `term-${i}`, [leaf(1000 + i)], { groupId: `group-${i}` })
        stored.unifiedTabs![ws]!.push({
          id: `chat-${i}`,
          entityId: `session-${i}`,
          groupId: `group-${i}`,
          worktreeId: ws,
          executionHostId: host,
          contentType: 'agent-session',
          agentSessionAgent: 'codex',
          label: `Old ${i}`,
          customLabel: null,
          color: null,
          sortOrder: 1,
          createdAt: 1
        })
        stored.tabGroups![ws]![0]!.tabOrder.push(`chat-${i}`)
      }

      let currentSession = stored
      const sessionListeners = new Set<WorkspaceSessionWriteListener>()
      const storeOwner = {
        getAllWorkspaceSessionPartitionIds: (): (typeof host)[] => [host],
        getWorkspaceSessionHostIds: (): (typeof host)[] => [host],
        getWorkspaceSession: () => currentSession,
        getPtyBindingGenerationVersion: () => 0,
        getSettings: () => ({ ...getDefaultSettings('/tmp'), tabAutoGenerateTitle: false }),
        getWorktreeMeta: () => undefined,
        onWorkspaceSessionWritten: (listener: WorkspaceSessionWriteListener) => {
          sessionListeners.add(listener)
          return () => {
            sessionListeners.delete(listener)
          }
        },
        onStateWritten: () => () => {}
      }
      const stream = new WorkspaceLayoutStream({
        store: () => storeOwner,
        homeHostId: () => host,
        liveTitle: () => null
      })
      const heldRows = new Map<string, RuntimeMobileSessionTabsSnapshot>()
      const replacedWorktrees: string[] = []
      const publisher = new MainSurfacePublisher({
        store: () => storeOwner,
        reads: () => stream,
        homeHostId: () => host,
        registered: () => null,
        exited: () => false,
        paneStartFact: () => null,
        readyGraphPublisher: () => 1,
        publish: () => {},
        heldRows: () => heldRows,
        replaceHeldRows: (worktreeId, next) => {
          replacedWorktrees.push(worktreeId)
          heldRows.set(worktreeId, next)
          return true
        },
        fenceRows: (rows) => rows,
        fenceRowsReadOnly: (rows) => rows,
        viewOf: () => null,
        publicationEpoch: () => 'epoch-1',
        worktreeInstanceId: () => undefined,
        keepsRuntimePage: () => false,
        runtimePageIds: () => new Set(),
        livePage: () => ({ certificateFailure: null }),
        externalRowChanges: () => ({ cursor: 1, dirty: new Set<string>() })
      })

      // Warm the saved-partition cache and seed owned rows once.
      readSavedPartition(host, currentSession, storeOwner)
      publisher.withMainSurfaces(1, { tabs: [], leaves: [] })
      publisher.refreshOwnedRows()
      replacedWorktrees.length = 0
      const fallbackTracker = createLayoutFallbackWindowTracker()

      // Send a large tabLabels patch touching 70 workspaces (> MAX_SLICED_WORKSPACES) plus 10 unchanged.
      const window = structuredClone(currentSession)
      const sentWorkspaces: string[] = []
      const tabLabels: Record<string, Record<string, string>> = {}
      for (let i = 0; i < 80; i += 1) {
        const ws = key(i)
        sentWorkspaces.push(ws)
        const nextLabel = i < 70 ? `New ${i}` : `Old ${i}`
        window.unifiedTabs![ws]![1]!.label = nextLabel
        tabLabels[ws] = { [`chat-${i}`]: nextLabel }
      }
      const record = { workspaces: sentWorkspaces, tabLabels }

      const { patch, partitionAdvance } = windowViewPatchForMain(
        currentSession,
        {},
        host,
        record,
        undefined,
        storeOwner
      )
      expect(partitionAdvance).toBeDefined()
      expect(partitionAdvance!.changedWorkspaces).toHaveLength(70)
      const patchFallbacks = fallbackTracker.read()?.fallbacks ?? {}
      expect(patchFallbacks['window_view_save.whole_partition_load']).toBeUndefined()
      expect(patchFallbacks['saved_partition.whole_load']).toBeUndefined()

      const prevSession = currentSession
      currentSession = { ...currentSession, ...patch }
      expect(
        advanceSavedPartitionForViewWrite({
          hostId: host,
          previousSession: prevSession,
          nextSession: currentSession,
          owner: storeOwner,
          desktopViewMaps: partitionAdvance!.desktopViewMaps,
          facts: partitionAdvance!.facts,
          changedWorkspaces: partitionAdvance!.changedWorkspaces
        })
      ).toBe(true)
      for (const listener of sessionListeners) {
        listener(host, new Set(partitionAdvance!.changedWorkspaces), new Set())
      }

      // Subsequent reads hit the owner cache without loadWholePartition, and row refresh stays dirty-scoped.
      const cachedAfterAdvance = readSavedPartition(host, currentSession, storeOwner)
      expect(cachedAfterAdvance.source).toBe('owner-cache')
      expect(publisher.refreshOwnedRows(undefined, true)).toBe(true)
      expect(fallbackTracker.read()).toBeNull()
      expect(replacedWorktrees).toHaveLength(70)
      expect(new Set(replacedWorktrees)).toEqual(
        new Set(Array.from({ length: 70 }, (_, i) => key(i)))
      )

      // Exact cache-content parity with a fresh load of the persisted session, and exact layout parity with a full merge.
      const freshLoaded = loadWorkspaceLayoutWithoutReport(
        host,
        currentSession,
        nameBasedLoadContext()
      )
      expect(cachedAfterAdvance.load.loaded.layout.workspaces).toEqual(
        freshLoaded.layout.workspaces
      )
      expect(cachedAfterAdvance.load.loaded.desktopView).toEqual(freshLoaded.desktopView)
      expect({
        tabLabels: cachedAfterAdvance.load.loaded.facts.tabLabels,
        terminalRows: cachedAfterAdvance.load.loaded.facts.terminalRows,
        scrollback: cachedAfterAdvance.load.loaded.facts.scrollback,
        browserTabs: cachedAfterAdvance.load.loaded.facts.browserTabs
      }).toEqual({
        tabLabels: freshLoaded.facts.tabLabels,
        terminalRows: freshLoaded.facts.terminalRows,
        scrollback: freshLoaded.facts.scrollback,
        browserTabs: freshLoaded.facts.browserTabs
      })
      expect(layoutOf(currentSession)).toEqual(layoutOf(mergedWindowSave(stored, window)))

      // The oracle must verify large-partition (> 64 workspaces) advances and throw on cache drift.
      const driftedFacts = {
        ...partitionAdvance!.facts,
        tabLabels: {
          ...partitionAdvance!.facts.tabLabels,
          [key(0)]: { 'chat-0': 'CORRUPTED' }
        }
      }
      expect(() =>
        advanceSavedPartitionForViewWrite({
          hostId: host,
          previousSession: currentSession,
          nextSession: { ...currentSession },
          owner: storeOwner,
          desktopViewMaps: partitionAdvance!.desktopViewMaps,
          facts: driftedFacts,
          changedWorkspaces: [key(0)]
        })
      ).toThrow(/saved-partition-layout-cache/)
    } finally {
      if (prevOracle === undefined) {
        delete process.env.ORCA_LAYOUT_CACHE_ORACLE
      } else {
        process.env.ORCA_LAYOUT_CACHE_ORACLE = prevOracle
      }
    }
  })
})
