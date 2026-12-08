// Perf contract (scale-audit F4):
// 1) windowViewPatchForMain reloaded the entire partition a second time via windowViewRecordOf when
//    record.workspaces exceeded MAX_SLICED_WORKSPACES (64), costing ~385-444 ms at Jinjing scale.
// 2) fenceWindowViewRecordByWorkspace scanned all workspaceKeys and loaded the entire partition via
//    collectPartitionedTabAndLeafIds even when no tab/leaf maps were present or when only a handful
//    of workspaces were foreign (~88.5 ms at Jinjing scale, 474 ms combined).
// Both must stay proportional to touched/foreign workspaces and match full-partition recomputes.

import { describe, expect, it, vi } from 'vitest'
import { getDefaultWorkspaceSession } from '../../shared/orca-profiles/constants'
import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host/execution-host'
import {
  MAIN_WINDOW_KEY,
  workspaceIdentityOf,
  type WorkspaceIdentity
} from '../../shared/window-ownership/window-claims'
import {
  loadWorkspaceLayoutWithoutReport,
  workspaceKeys
} from '../../shared/workspace-layout/persistence/workspace-layout-load'
import type * as WorkspaceLoad from '../../shared/workspace-layout/persistence/workspace-layout-load-workspace'
import { nameBasedLoadContext } from '../../shared/workspace-layout/persistence/workspace-layout-minted-ids'
import {
  unkeptViewRecordEntries,
  windowViewRecordOf,
  withWindowViewRecord,
  type WindowViewRecord
} from '../../shared/workspace-layout/persistence/window-view-record'
import {
  isLayoutSessionField,
  withoutLayoutSessionFields
} from '../../shared/workspace-layout/persistence/workspace-layout-beside'
import {
  patchStoredSession,
  type TouchedSessionRecords
} from '../../shared/workspace-layout/persistence/workspace-layout-record-patch'
import { saveWorkspaceLayout } from '../../shared/workspace-layout/persistence/workspace-layout-save'
import { collectLayoutLeafIdsInOrder } from '../../shared/workspace-layout/terminal-topology/terminal-pane-tree'
import type { WorkspaceSessionState } from '../../shared/workspace-session/workspace-session-state-types'
import {
  fenceWindowViewRecordByWorkspace,
  filterRecordByKeys,
  isOwnedBySender,
  type WorkspaceOwnerLookup
} from '../runtime/window-ownership/window-view-record-fence'
import { addStoredTabsAndLeaves } from '../runtime/window-ownership/window-view-record-tab-leaf-partition'
import { windowViewPatchForMain } from './window-save-view'

const work = vi.hoisted(() => ({ loads: 0 }))

vi.mock('../../shared/workspace-layout/layout-owner-switch', () => ({
  ORCA_LAYOUT_OWNER_IS_MAIN: true
}))

vi.mock(
  '../../shared/workspace-layout/persistence/workspace-layout-load-workspace',
  async (importOriginal) => {
    const actual = await importOriginal<typeof WorkspaceLoad>()
    return {
      ...actual,
      loadWorkspace: (...args: Parameters<typeof actual.loadWorkspace>) => {
        work.loads++
        return actual.loadWorkspace(...args)
      }
    }
  }
)

const key = (n: number): string => `repo-1::/fleet/w${n}`
const leaf = (n: number): string => `${n.toString(16).padStart(8, '0')}-0000-4000-8000-000000000000`

function fleet(workspaces: number): WorkspaceSessionState {
  const session: WorkspaceSessionState = {
    ...getDefaultWorkspaceSession(),
    unifiedTabs: {},
    tabGroups: {},
    tabGroupLayouts: {}
  }
  for (let n = 0; n < workspaces; n++) {
    const wt = key(n)
    const tabId = `t${n}`
    const groupId = `g${n}`
    session.tabsByWorktree[wt] = [
      {
        id: tabId,
        ptyId: null,
        worktreeId: wt,
        title: `Terminal ${n}`,
        defaultTitle: `Terminal ${n}`,
        customTitle: null,
        color: null,
        sortOrder: 0,
        createdAt: 1
      }
    ]
    session.terminalLayoutsByTabId[tabId] = {
      root: { type: 'leaf', leafId: leaf(n) },
      activeLeafId: leaf(n),
      expandedLeafId: null
    }
    session.unifiedTabs![wt] = [
      {
        id: tabId,
        entityId: tabId,
        worktreeId: wt,
        contentType: 'terminal',
        label: `Terminal ${n}`,
        customLabel: null,
        color: null,
        groupId,
        sortOrder: 0,
        createdAt: 1
      }
    ]
    session.tabGroups![wt] = [
      { id: groupId, worktreeId: wt, activeTabId: tabId, tabOrder: [tabId] }
    ]
    session.tabGroupLayouts![wt] = { type: 'leaf', groupId }
  }
  return session
}

describe('windowViewPatchForMain & fenceWindowViewRecordByWorkspace scale contract', () => {
  it('avoids full 2,000-workspace loads for a 100-workspace view save and fence', () => {
    const stored = fleet(2_000)
    const keys100 = Array.from({ length: 100 }, (_, i) => key(i))
    const ownerOf = (ws: string) => (ws.endsWith(key(1)) ? 'popout-1' : MAIN_WINDOW_KEY)

    // 1) Workspace-keyed-only record (e.g. groups/lastFocusedAt): fencing must do 0 workspace loads!
    const groupsOnlyRecord: WindowViewRecord = {
      workspaces: keys100,
      groups: {
        [key(0)]: { g0: { activeTabId: 't0', recentTabIds: ['t0'] } },
        [key(1)]: { g1: { activeTabId: 't1', recentTabIds: ['t1'] } }
      }
    }
    work.loads = 0
    const fencedGroups = fenceWindowViewRecordByWorkspace(
      stored,
      groupsOnlyRecord,
      LOCAL_EXECUTION_HOST_ID,
      MAIN_WINDOW_KEY,
      ownerOf,
      true
    )
    expect(work.loads).toBe(0)
    expect(fencedGroups?.workspaces).toHaveLength(99)
    expect(fencedGroups?.groups).toEqual({
      [key(0)]: { g0: { activeTabId: 't0', recentTabIds: ['t0'] } }
    })

    // 2) Record with panes/scrollback on 100 workspaces while 1 pop-out exists:
    //    fencing must load only the foreign + referenced workspaces, NOT all 2,000!
    const panesRecord: WindowViewRecord = {
      workspaces: keys100,
      groups: {
        [key(0)]: { g0: { activeTabId: 't0', recentTabIds: ['t0'] } }
      },
      panes: {
        t0: { activeLeafId: leaf(0), expandedLeafId: null },
        t1: { activeLeafId: leaf(1), expandedLeafId: null }
      }
    }
    work.loads = 0
    const fencedPanes = fenceWindowViewRecordByWorkspace(
      stored,
      panesRecord,
      LOCAL_EXECUTION_HOST_ID,
      MAIN_WINDOW_KEY,
      ownerOf,
      true
    )
    expect(work.loads).toBeLessThanOrEqual(10)
    expect(fencedPanes?.panes).toEqual({
      t0: { activeLeafId: leaf(0), expandedLeafId: null }
    })

    // 3) windowViewPatchForMain on 100 workspaces out of 2,000 must stay sliced (<= 250 total loads
    //    across merge + unkept readback, NOT 4,000 full-partition loads!).
    work.loads = 0
    const patched = windowViewPatchForMain(stored, {}, LOCAL_EXECUTION_HOST_ID, fencedPanes)
    expect(patched.unkept).toBeUndefined()
    expect(work.loads).toBeLessThanOrEqual(250)

    // 4) Full-partition (2,000-workspace) record with 0 or 2 changed workspaces must NOT reload the
    //    full partition a second time for `unkept` (<= 2,010 workspace loads, NOT 4,000!).
    const allKeys = Array.from({ length: 2_000 }, (_, i) => key(i))
    const fullRecord = windowViewRecordOf(LOCAL_EXECUTION_HOST_ID, stored, allKeys)
    work.loads = 0
    const unchangedFull = windowViewPatchForMain(stored, {}, LOCAL_EXECUTION_HOST_ID, fullRecord)
    expect(unchangedFull.unkept).toBeUndefined()
    expect(work.loads).toBe(2_000)

    const twoChangedRecord: WindowViewRecord = {
      ...fullRecord,
      groups: {
        ...fullRecord.groups,
        [key(3)]: { g3: { activeTabId: null } },
        [key(7)]: { g7: { activeTabId: null } }
      }
    }
    work.loads = 0
    const twoChangedFull = windowViewPatchForMain(
      stored,
      {},
      LOCAL_EXECUTION_HOST_ID,
      twoChangedRecord
    )
    expect(twoChangedFull.unkept).toBeUndefined()
    expect(work.loads).toBeLessThanOrEqual(2_010)

    // 5) Visit-only full-partition record (no view/fact maps): 0 workspace loads when all visited
    //    workspaces already exist in `tabsByWorktree`.
    work.loads = 0
    const visitOnly = windowViewPatchForMain(
      stored,
      { lastVisitedAtByWorktreeId: { [key(0)]: 1_700_000_000_001 } },
      LOCAL_EXECUTION_HOST_ID,
      { workspaces: allKeys }
    )
    expect(visitOnly.unkept).toBeUndefined()
    expect(work.loads).toBe(0)
  })

  it('matches full-partition oracle at 1,200 workspaces (adaptive cap 300) with reminted leaves and shared rows', () => {
    const createRng = (seed: number) => {
      let s = seed
      return () => {
        s = (s * 1103515245 + 12345) % 2147483648
        return s / 2147483648
      }
    }
    const buildComplexFleet = (n: number, rand: () => number): WorkspaceSessionState => {
      const session = fleet(n)
      for (let i = 0; i < n; i++) {
        const secondLeaf = rand() < 0.1 && i > 0 ? leaf(10000 + i - 1) : leaf(10000 + i)
        session.terminalLayoutsByTabId[`t${i}`] = {
          root: {
            type: 'split',
            direction: 'vertical',
            ratio: 0.5,
            first: { type: 'leaf', leafId: leaf(i) },
            second: { type: 'leaf', leafId: secondLeaf }
          },
          activeLeafId: leaf(i),
          expandedLeafId: null
        }
      }
      for (let i = 5; i < n; i += 37) {
        session.tabsByWorktree[key(i)] = [
          ...session.tabsByWorktree[key(i)]!,
          session.tabsByWorktree[key(i - 3)]![0]!
        ]
      }
      return session
    }
    const referenceFence = (
      stored: WorkspaceSessionState,
      record: WindowViewRecord,
      sender: string,
      ownerOf: WorkspaceOwnerLookup
    ): WindowViewRecord => {
      const ownsWs = (ws: string) => isOwnedBySender(ownerOf, sender, LOCAL_EXECUTION_HOST_ID, ws)
      const ownedWorkspaces = record.workspaces.filter(ownsWs)
      const allOwned = ownedWorkspaces.length === record.workspaces.length
      if (allOwned && !workspaceKeys(stored).some((ws) => !ownsWs(ws))) {
        return record
      }
      const ownedTabIds = new Set<string>()
      const foreignTabIds = new Set<string>()
      const ownedLeafIds = new Set<string>()
      const foreignLeafIds = new Set<string>()
      const loaded = loadWorkspaceLayoutWithoutReport(
        LOCAL_EXECUTION_HOST_ID,
        stored,
        nameBasedLoadContext()
      )
      for (const [wsKey, ws] of Object.entries(loaded.layout.workspaces)) {
        const owned = ownsWs(wsKey)
        for (const tab of ws.tabs) {
          if (tab.kind !== 'terminal') {
            continue
          }
          ;(owned ? ownedTabIds : foreignTabIds).add(tab.entityId)
          for (const l of collectLayoutLeafIdsInOrder(tab.panes.root)) {
            ;(owned ? ownedLeafIds : foreignLeafIds).add(l)
          }
        }
      }
      for (const [wsKey, tabs] of Object.entries(stored.tabsByWorktree ?? {})) {
        const owned = ownsWs(wsKey)
        addStoredTabsAndLeaves(
          stored,
          tabs,
          owned ? ownedTabIds : foreignTabIds,
          owned ? ownedLeafIds : foreignLeafIds
        )
      }
      const allowWindowOnly = allOwned && ownedWorkspaces.length > 0
      const ownsTab = (id: string) =>
        ownedTabIds.has(id) || (allowWindowOnly && !foreignTabIds.has(id))
      const ownsLeaf = (id: string) =>
        ownedLeafIds.has(id) || (allowWindowOnly && !foreignLeafIds.has(id))
      return {
        workspaces: ownedWorkspaces,
        ...(record.groups !== undefined
          ? { groups: filterRecordByKeys(record.groups, ownsWs) }
          : {}),
        ...(record.lastFocusedAt !== undefined
          ? { lastFocusedAt: filterRecordByKeys(record.lastFocusedAt, ownsWs) }
          : {}),
        ...(record.editorDrafts !== undefined
          ? { editorDrafts: filterRecordByKeys(record.editorDrafts, ownsWs) }
          : {}),
        ...(record.panes !== undefined ? { panes: filterRecordByKeys(record.panes, ownsTab) } : {}),
        ...(record.scrollback !== undefined
          ? { scrollback: filterRecordByKeys(record.scrollback, ownsLeaf) }
          : {}),
        ...(record.terminalRows !== undefined
          ? { terminalRows: filterRecordByKeys(record.terminalRows, ownsTab) }
          : {}),
        ...(record.tabLabels !== undefined
          ? { tabLabels: filterRecordByKeys(record.tabLabels, ownsWs) }
          : {}),
        ...(record.browserTabs !== undefined
          ? { browserTabs: filterRecordByKeys(record.browserTabs, ownsWs) }
          : {})
      }
    }

    for (let seed = 1; seed <= 8; seed++) {
      const rand = createRng(seed)
      const n = 1_200
      const stored = buildComplexFleet(n, rand)
      const popouts = ['p1', 'p2', 'p3']
      const owners = new Map<WorkspaceIdentity, string>()
      const nForeign = [1, 2, 10, 40, 200][seed % 5]!
      for (let i = 0; i < nForeign; i++) {
        owners.set(
          workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, key(Math.floor(rand() * n))),
          popouts[i % 3]!
        )
      }
      const sender = seed % 7 === 0 ? 'p1' : MAIN_WINDOW_KEY
      const ownerOf: WorkspaceOwnerLookup = (ws) => owners.get(ws) ?? MAIN_WINDOW_KEY
      const start = Math.floor(rand() * 100)
      const len = 65 + Math.floor(rand() * 330)
      const ws = Array.from({ length: len }, (_, i) => key((start + i) % n))
      const base = windowViewRecordOf(LOCAL_EXECUTION_HOST_ID, stored, ws)
      const loaded = loadWorkspaceLayoutWithoutReport(
        LOCAL_EXECUTION_HOST_ID,
        stored,
        nameBasedLoadContext()
      )
      const scrollback: NonNullable<WindowViewRecord['scrollback']> = {
        [leaf(99998)]: { buffer: 'window-only' }
      }
      const panes: NonNullable<WindowViewRecord['panes']> = {
        'window-only': { activeLeafId: leaf(99999), expandedLeafId: null }
      }
      for (const k of ws) {
        for (const tab of loaded.layout.workspaces[k]?.tabs ?? []) {
          if (tab.kind !== 'terminal') {
            continue
          }
          const leaves = collectLayoutLeafIdsInOrder(tab.panes.root)
          for (const l of leaves) {
            scrollback[l] = { buffer: `sb-${l}` }
          }
          panes[tab.entityId] = {
            activeLeafId: leaves.at(-1) ?? null,
            expandedLeafId: null
          }
        }
      }
      const record: WindowViewRecord = { ...base, panes, scrollback }

      const actualFenced = fenceWindowViewRecordByWorkspace(
        stored,
        record,
        LOCAL_EXECUTION_HOST_ID,
        sender,
        ownerOf,
        true
      )!
      const expectedFenced = referenceFence(stored, record, sender, ownerOf)
      expect(actualFenced, `seed=${seed} 1200-wt fence`).toEqual(expectedFenced)

      const actualPatched = windowViewPatchForMain(
        stored,
        {},
        LOCAL_EXECUTION_HOST_ID,
        actualFenced
      )
      const fullLoaded = loadWorkspaceLayoutWithoutReport(
        LOCAL_EXECUTION_HOST_ID,
        stored,
        nameBasedLoadContext()
      )
      const fullJoined = saveWorkspaceLayout(
        withWindowViewRecord(fullLoaded, expectedFenced, stored)
      )
      const fullTouched: TouchedSessionRecords = new Map()
      const fullSession = patchStoredSession(
        stored,
        saveWorkspaceLayout(fullLoaded),
        fullJoined,
        fullTouched
      )
      const expectedPatch: Record<string, unknown> = { ...withoutLayoutSessionFields({}) }
      const fullFields: Readonly<Record<string, unknown>> = fullSession
      for (const field of fullTouched.keys()) {
        if (isLayoutSessionField(field)) {
          expectedPatch[field] = fullFields[field]
        }
      }
      const expectedUnkept = unkeptViewRecordEntries(
        expectedFenced,
        windowViewRecordOf(LOCAL_EXECUTION_HOST_ID, fullJoined, expectedFenced.workspaces, null, {
          skipSlice: true
        })
      )
      expect(actualPatched.patch, `seed=${seed} 1200-wt patch`).toEqual(expectedPatch)
      expect(actualPatched.unkept, `seed=${seed} 1200-wt unkept`).toEqual(
        Object.keys(expectedUnkept).length > 0 ? expectedUnkept : undefined
      )
    }
  })
})
