// A window's view record must store what merging the window's whole save into main's layout stored, so dropping the
// window's layout fields loses no focus, selection, title, draft or scrollback.

import { describe, expect, it, vi } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host/execution-host'

vi.mock('../../shared/workspace-layout/layout-owner-switch', () => ({
  ORCA_LAYOUT_OWNER_IS_MAIN: true
}))
import { getDefaultWorkspaceSession } from '../../shared/orca-profiles/constants'
import { loadWorkspaceLayoutWithoutReport } from '../../shared/workspace-layout/persistence/workspace-layout-load'
import { nameBasedLoadContext } from '../../shared/workspace-layout/persistence/workspace-layout-minted-ids'
import { patchStoredSession } from '../../shared/workspace-layout/persistence/workspace-layout-record-patch'
import { saveWorkspaceLayout } from '../../shared/workspace-layout/persistence/workspace-layout-save'
import { windowViewRecordOf } from '../../shared/workspace-layout/persistence/window-view-record'
import type { WorkspaceSessionState } from '../../shared/workspace-session/workspace-session-state-types'
import {
  addTerminal,
  fleet,
  key,
  leaf
} from './terminal-topology/pane-admission/pane-admission-slice.test-fixture'
import { isLayoutField, windowViewPatchForMain, windowViewSaveForMain } from './window-save-view'
import { windowWrittenWorkspacesForFullSave } from './window-session-written-workspaces'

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

  it('matches full recompute across >64 workspaces with reminted leaves, duplicate leaves, and shared rows (oracle active)', () => {
    const prevOracle = process.env.ORCA_LAYOUT_CACHE_ORACLE
    process.env.ORCA_LAYOUT_CACHE_ORACLE = '1'
    try {
      const makeRng = (seed: number) => {
        let s = seed
        return () => (s = (s * 1103515245 + 12345) % 2147483648) / 2147483648
      }
      const makeLargeFleet = (n: number, r: () => number, mode: number): WorkspaceSessionState => {
        const session: WorkspaceSessionState = {
          ...getDefaultWorkspaceSession(),
          unifiedTabs: {},
          tabGroups: {},
          tabGroupLayouts: {},
          lastVisitedAtByWorktreeId: {}
        }
        for (let i = 0; i < n; i++) {
          const wt = key(i)
          const groupId = `g${i}`
          const tabs = 1 + (i % 3 === 0 ? 1 : 0)
          session.tabsByWorktree[wt] = []
          session.unifiedTabs![wt] = []
          const order: string[] = []
          for (let t = 0; t < tabs; t++) {
            const tabId = `t${i}-${t}`
            order.push(tabId)
            session.tabsByWorktree[wt]!.push({
              id: tabId,
              ptyId: null,
              worktreeId: wt,
              title: `T${i}`,
              defaultTitle: `T${i}`,
              customTitle: null,
              color: null,
              sortOrder: t,
              createdAt: 1
            })
            const a = leaf(i * 10 + t * 2)
            let b = leaf(i * 10 + t * 2 + 1)
            // mode 1: within-workspace duplicate leaf; mode 2: cross-workspace duplicate (reminted by Loader)
            if (mode === 1 && t === 1 && r() < 0.5) {
              b = leaf(i * 10)
            }
            if (mode === 2 && i > 0 && r() < 0.15) {
              b = leaf((i - 1) * 10)
            }
            session.terminalLayoutsByTabId[tabId] = {
              root: {
                type: 'split',
                direction: 'vertical',
                ratio: 0.5,
                first: { type: 'leaf', leafId: a },
                second: { type: 'leaf', leafId: b }
              },
              activeLeafId: a,
              expandedLeafId: null
            }
            session.unifiedTabs![wt]!.push({
              id: tabId,
              entityId: tabId,
              worktreeId: wt,
              contentType: 'terminal',
              label: `T${i}`,
              customLabel: null,
              color: null,
              groupId,
              sortOrder: t,
              createdAt: 1
            })
          }
          session.tabGroups![wt] = [
            { id: groupId, worktreeId: wt, activeTabId: order[0]!, tabOrder: order }
          ]
          session.tabGroupLayouts![wt] = { type: 'leaf', groupId }
          session.lastVisitedAtByWorktreeId![wt] = 1
        }
        // mode 3: shared row listed by two workspaces
        if (mode === 3) {
          for (let i = 5; i < n; i += 19) {
            session.tabsByWorktree[key(i)] = [
              ...session.tabsByWorktree[key(i)]!,
              session.tabsByWorktree[key(i - 3)]![0]!
            ]
          }
        }
        return session
      }

      // 32 seeds across all 4 modes (including cross-workspace reminted leaves & shared rows) and 0/1/3/12 changes.
      for (let seed = 1; seed <= 32; seed++) {
        const r = makeRng(seed)
        const mode = seed % 4
        const stored = makeLargeFleet(80, r, mode)
        const win = structuredClone(stored)
        const nChanges = [0, 1, 3, 12][seed % 4]!
        for (let c = 0; c < nChanges; c++) {
          const i = Math.floor(r() * 80)
          const wt = key(i)
          const tabId = `t${i}-0`
          const kind = Math.floor(r() * 7)
          const layout = win.terminalLayoutsByTabId[tabId]!
          const split = layout.root
          if (
            !split ||
            split.type !== 'split' ||
            split.first.type !== 'leaf' ||
            split.second.type !== 'leaf'
          ) {
            continue
          }
          const leaves = [split.first.leafId, split.second.leafId]
          if (kind === 0) {
            layout.buffersByLeafId = { [leaves[1]!]: `sb-${seed}-${c}` }
          } else if (kind === 1) {
            layout.expandedLeafId = leaves[1]!
          } else if (kind === 2) {
            layout.activeLeafId = leaves[1]!
          } else if (kind === 3) {
            win.unifiedTabs![wt]![0]!.label = `L-${seed}-${c}`
          } else if (kind === 4 && win.tabGroups![wt]![0]!.tabOrder.length > 1) {
            win.tabGroups![wt]![0]!.activeTabId = win.tabGroups![wt]![0]!.tabOrder[1]!
          } else if (kind === 5) {
            const t1 = win.terminalLayoutsByTabId[`t${i}-1`]
            if (t1?.root && t1.root.type === 'split' && t1.root.second.type === 'leaf') {
              t1.buffersByLeafId = { [t1.root.second.leafId]: `sb2-${seed}-${c}` }
            }
          } else if (kind === 6) {
            win.lastVisitedAtByWorktreeId![`repo-1::/fleet/new${seed}`] = 5
          }
        }
        const record = windowViewRecordOf(host, win, null)
        // Oracle runs inside windowViewSaveForMain when narrowed !== record, and we also assert directly.
        const saved = windowViewSaveForMain(stored, withoutLayout(win), host, record)
        expect(layoutOf(saved), `seed=${seed} mode=${mode}`).toEqual(
          layoutOf(mergedWindowSave(stored, win))
        )
      }
    } finally {
      if (prevOracle === undefined) {
        delete process.env.ORCA_LAYOUT_CACHE_ORACLE
      } else {
        process.env.ORCA_LAYOUT_CACHE_ORACLE = prevOracle
      }
    }
  })

  it('windowWrittenWorkspacesForFullSave preserves scoped and unscoped contracts for non-layout fields', () => {
    const stored = fleet()
    const unchanged = structuredClone(stored)
    expect(windowWrittenWorkspacesForFullSave(stored, unchanged, new Map())).toEqual({
      workspaces: new Set(),
      refs: new Set()
    })

    // Non-layout workspace field (`activeGroupIdByWorktree`) changed on reload/pop-out close -> reported in scope.
    const withGroupChange: WorkspaceSessionState = {
      ...structuredClone(stored),
      activeGroupIdByWorktree: {
        ...stored.activeGroupIdByWorktree,
        [key(2)]: 'group-alt'
      }
    }
    expect(
      windowWrittenWorkspacesForFullSave(stored, withGroupChange, new Map())?.workspaces
    ).toEqual(new Set([key(2)]))

    // Non-layout workspace-claim key added -> reported in scope; value-only update -> no-op.
    const withClaimAdded: WorkspaceSessionState = {
      ...structuredClone(stored),
      lastVisitedAtByWorktreeId: {
        ...stored.lastVisitedAtByWorktreeId,
        [key(99)]: 123
      }
    }
    expect(
      windowWrittenWorkspacesForFullSave(stored, withClaimAdded, new Map())?.workspaces
    ).toEqual(new Set([key(99)]))

    // Non-layout whole field (`remoteSessionIdsByTabId`) changed -> falls back to unscoped (`undefined`).
    const withRemoteChange: WorkspaceSessionState = {
      ...structuredClone(stored),
      remoteSessionIdsByTabId: { t1: 'remote-1' }
    }
    expect(windowWrittenWorkspacesForFullSave(stored, withRemoteChange, new Map())).toBeUndefined()
  })
})
