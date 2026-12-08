// Differential oracle covering adaptive slice (>64 workspaces), hint-seeded fence, and post-load narrowing
// against an independent full-partition reference recompute (where ORCA_LAYOUT_CACHE_ORACLE skips >64).

import { describe, expect, it, vi } from 'vitest'
import { getDefaultWorkspaceSession } from '../../shared/orca-profiles/constants'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../shared/execution-host/execution-host'
import {
  MAIN_WINDOW_KEY,
  workspaceIdentityOf,
  type WorkspaceIdentity
} from '../../shared/window-ownership/window-claims'
import {
  windowViewRecordOf,
  withWindowViewRecord,
  unkeptViewRecordEntries,
  type WindowViewRecord
} from '../../shared/workspace-layout/persistence/window-view-record'
import {
  isLayoutSessionField,
  withoutLayoutSessionFields
} from '../../shared/workspace-layout/persistence/workspace-layout-beside'
import {
  loadWorkspaceLayoutWithoutReport,
  workspaceKeys
} from '../../shared/workspace-layout/persistence/workspace-layout-load'
import { nameBasedLoadContext } from '../../shared/workspace-layout/persistence/workspace-layout-minted-ids'
import {
  patchStoredSession,
  type TouchedSessionRecords
} from '../../shared/workspace-layout/persistence/workspace-layout-record-patch'
import { saveWorkspaceLayout } from '../../shared/workspace-layout/persistence/workspace-layout-save'
import { collectLayoutLeafIdsInOrder } from '../../shared/workspace-layout/terminal-topology/terminal-pane-tree'
import type {
  WorkspaceSessionPatch,
  WorkspaceSessionState
} from '../../shared/workspace-session/workspace-session-state-types'
import {
  fenceWindowViewRecordByWorkspace,
  filterRecordByKeys,
  isOwnedBySender,
  type WorkspaceOwnerLookup
} from '../runtime/window-ownership/window-view-record-fence'
import { addStoredTabsAndLeaves } from '../runtime/window-ownership/window-view-record-tab-leaf-partition'
import { windowViewPatchForMain } from './window-save-view'

vi.mock('../../shared/workspace-layout/layout-owner-switch', () => ({
  ORCA_LAYOUT_OWNER_IS_MAIN: true
}))

const key = (n: number): string => `repo-1::/fleet/w${n}`
const leaf = (n: number): string => `${n.toString(16).padStart(8, '0')}-0000-4000-8000-000000000000`

function createRng(seed: number): () => number {
  let state = seed
  return () => {
    state = (state * 1103515245 + 12345) % 2147483648
    return state / 2147483648
  }
}

function buildFleet(n: number, rand: () => number): WorkspaceSessionState {
  const session: WorkspaceSessionState = {
    ...getDefaultWorkspaceSession(),
    unifiedTabs: {},
    tabGroups: {},
    tabGroupLayouts: {}
  }
  for (let i = 0; i < n; i++) {
    const wt = key(i)
    const tabId = `t${i}`
    const groupId = `g${i}`
    const row = {
      id: tabId,
      ptyId: null,
      worktreeId: wt,
      title: `T${i}`,
      defaultTitle: `T${i}`,
      customTitle: null,
      color: null,
      sortOrder: 0,
      createdAt: 1
    }
    session.tabsByWorktree[wt] = [row]
    // Duplicate leaf ids across workspaces force v5 leaf reminting during load.
    const secondLeaf = rand() < 0.1 && i > 0 ? leaf(10000 + i - 1) : leaf(10000 + i)
    session.terminalLayoutsByTabId[tabId] = {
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
    session.unifiedTabs![wt] = [
      {
        id: tabId,
        entityId: tabId,
        worktreeId: wt,
        contentType: 'terminal',
        label: `T${i}`,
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
  // Shared rows: a terminal row listed in two workspaces.
  for (let i = 5; i < n; i += 37) {
    session.tabsByWorktree[key(i)] = [
      ...session.tabsByWorktree[key(i)]!,
      session.tabsByWorktree[key(i - 3)]![0]!
    ]
  }
  return session
}

/** Independent full-partition reference for `fenceWindowViewRecordByWorkspace` (no hints or slicing). */
function referenceFence(
  stored: WorkspaceSessionState,
  record: WindowViewRecord,
  partition: ExecutionHostId,
  senderWindowKey: string,
  ownerOf: WorkspaceOwnerLookup
): WindowViewRecord {
  const ownsWorkspace = (ws: string) => isOwnedBySender(ownerOf, senderWindowKey, partition, ws)
  const ownedWorkspaces = record.workspaces.filter(ownsWorkspace)
  const allRecordWorkspacesOwned = ownedWorkspaces.length === record.workspaces.length
  const hasForeignStored = workspaceKeys(stored).some((ws) => !ownsWorkspace(ws))
  if (allRecordWorkspacesOwned && !hasForeignStored) {
    return record
  }
  const ownedTabIds = new Set<string>()
  const foreignTabIds = new Set<string>()
  const ownedLeafIds = new Set<string>()
  const foreignLeafIds = new Set<string>()
  const loaded = loadWorkspaceLayoutWithoutReport(partition, stored, nameBasedLoadContext())
  for (const [wsKey, workspace] of Object.entries(loaded.layout.workspaces)) {
    const owned = ownsWorkspace(wsKey)
    const tabSet = owned ? ownedTabIds : foreignTabIds
    const leafSet = owned ? ownedLeafIds : foreignLeafIds
    for (const tab of workspace.tabs) {
      if (tab.kind !== 'terminal') {
        continue
      }
      tabSet.add(tab.entityId)
      for (const leafId of collectLayoutLeafIdsInOrder(tab.panes.root)) {
        leafSet.add(leafId)
      }
    }
  }
  for (const [wsKey, tabs] of Object.entries(stored.tabsByWorktree ?? {})) {
    const owned = ownsWorkspace(wsKey)
    addStoredTabsAndLeaves(
      stored,
      tabs,
      owned ? ownedTabIds : foreignTabIds,
      owned ? ownedLeafIds : foreignLeafIds
    )
  }
  const allowWindowOnly = allRecordWorkspacesOwned && ownedWorkspaces.length > 0
  const ownsTab = (tabId: string) =>
    ownedTabIds.has(tabId) || (allowWindowOnly && !foreignTabIds.has(tabId))
  const ownsLeaf = (leafId: string) =>
    ownedLeafIds.has(leafId) || (allowWindowOnly && !foreignLeafIds.has(leafId))
  return {
    workspaces: ownedWorkspaces,
    ...(record.groups !== undefined
      ? { groups: filterRecordByKeys(record.groups, ownsWorkspace) }
      : {}),
    ...(record.lastFocusedAt !== undefined
      ? { lastFocusedAt: filterRecordByKeys(record.lastFocusedAt, ownsWorkspace) }
      : {}),
    ...(record.editorDrafts !== undefined
      ? { editorDrafts: filterRecordByKeys(record.editorDrafts, ownsWorkspace) }
      : {}),
    ...(record.panes !== undefined ? { panes: filterRecordByKeys(record.panes, ownsTab) } : {}),
    ...(record.scrollback !== undefined
      ? { scrollback: filterRecordByKeys(record.scrollback, ownsLeaf) }
      : {}),
    ...(record.terminalRows !== undefined
      ? { terminalRows: filterRecordByKeys(record.terminalRows, ownsTab) }
      : {}),
    ...(record.tabLabels !== undefined
      ? { tabLabels: filterRecordByKeys(record.tabLabels, ownsWorkspace) }
      : {}),
    ...(record.browserTabs !== undefined
      ? { browserTabs: filterRecordByKeys(record.browserTabs, ownsWorkspace) }
      : {})
  }
}

/** Independent full-partition reference for `windowViewPatchForMain` (no slicing or post-load narrowing). */
function referencePatch(
  stored: WorkspaceSessionState,
  patch: WorkspaceSessionPatch,
  partition: ExecutionHostId,
  record: WindowViewRecord
): {
  patch: WorkspaceSessionPatch
  touched: TouchedSessionRecords
  unkept?: Record<string, string[]>
} {
  const own = withoutLayoutSessionFields(patch)
  const touched: TouchedSessionRecords = new Map()
  if (record.workspaces.length === 0) {
    return { patch: own, touched }
  }
  const saved = { ...stored, ...own }
  const context = nameBasedLoadContext()
  const loaded = loadWorkspaceLayoutWithoutReport(partition, stored, context)
  const visited = saved.lastVisitedAtByWorktreeId
  let nextLayout = loaded.layout
  if (visited) {
    const added = Object.keys(loaded.layout.workspaces).filter(
      (k) => Object.hasOwn(visited, k) && !loaded.layout.legacy.terminalRowOwners[k]
    )
    if (added.length > 0) {
      const owners = { ...loaded.layout.legacy.terminalRowOwners }
      for (const k of added) {
        owners[k] = true
      }
      nextLayout = {
        ...loaded.layout,
        legacy: { ...loaded.layout.legacy, terminalRowOwners: owners }
      }
    }
  }
  const joined = saveWorkspaceLayout({
    ...withWindowViewRecord(loaded, record, saved),
    layout: nextLayout
  })
  const before = saveWorkspaceLayout(loaded)
  const session = patchStoredSession(stored, before, joined, touched)
  const result: Record<string, unknown> = { ...own }
  const mains: Readonly<Record<string, unknown>> = session
  for (const field of touched.keys()) {
    if (isLayoutSessionField(field)) {
      result[field] = mains[field]
    }
  }
  const unkept =
    Object.keys(record).length > 1
      ? unkeptViewRecordEntries(
          record,
          windowViewRecordOf(partition, joined, record.workspaces, null, { skipSlice: true })
        )
      : undefined
  return {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test oracle matches production shape.
    patch: result as WorkspaceSessionPatch,
    touched,
    ...(unkept && Object.keys(unkept).length > 0 ? { unkept } : {})
  }
}

function normalizeTouched(
  touched: TouchedSessionRecords | null
): Record<string, string[] | null> | null {
  if (!touched) {
    return null
  }
  const out: Record<string, string[] | null> = {}
  for (const [field, keys] of touched) {
    if (isLayoutSessionField(field)) {
      out[field] = keys ? [...keys].sort() : null
    }
  }
  return out
}

describe('window-save-view & fence differential oracle (>64 workspaces)', () => {
  it('matches full-partition reference across 300-workspace fleets with adaptive slicing, hinted fencing, reminted leaves, and shared rows', () => {
    let sawRemintedLeaf = false
    let sawAdaptiveSlice = false
    let sawPostLoadNarrow = false

    for (let seed = 1; seed <= 40; seed++) {
      const rand = createRng(seed)
      const n = 300
      const stored = buildFleet(n, rand)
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
      const len = 65 + Math.floor(rand() * 150)
      const ws = Array.from({ length: len }, (_, i) => key((start + i) % n))
      const base = windowViewRecordOf(LOCAL_EXECUTION_HOST_ID, stored, ws)
      const loaded = loadWorkspaceLayoutWithoutReport(
        LOCAL_EXECUTION_HOST_ID,
        stored,
        nameBasedLoadContext()
      )
      const scrollback: NonNullable<WindowViewRecord['scrollback']> = {
        [leaf(99998)]: { buffer: 'window-only-sb' }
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
            if (!l.startsWith('0000')) {
              sawRemintedLeaf = true
            }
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
      const expectedFenced = referenceFence(
        stored,
        record,
        LOCAL_EXECUTION_HOST_ID,
        sender,
        ownerOf
      )
      expect(actualFenced, `seed=${seed} fence mismatch`).toEqual(expectedFenced)

      if (actualFenced.workspaces.length > 64 && actualFenced.workspaces.length <= 75) {
        sawAdaptiveSlice = true
      } else if (actualFenced.workspaces.length > 75) {
        sawPostLoadNarrow = true
      }

      const actualPatched = windowViewPatchForMain(
        stored,
        {},
        LOCAL_EXECUTION_HOST_ID,
        actualFenced
      )
      const expectedPatched = referencePatch(stored, {}, LOCAL_EXECUTION_HOST_ID, expectedFenced)
      expect(actualPatched.patch, `seed=${seed} patch mismatch`).toEqual(expectedPatched.patch)
      expect(actualPatched.unkept, `seed=${seed} unkept mismatch`).toEqual(expectedPatched.unkept)
      expect(normalizeTouched(actualPatched.touched), `seed=${seed} touched mismatch`).toEqual(
        normalizeTouched(expectedPatched.touched)
      )
    }

    expect(sawRemintedLeaf).toBe(true)
    expect(sawAdaptiveSlice).toBe(true)
    expect(sawPostLoadNarrow).toBe(true)
  })

  it('matches full-partition reference for whole-partition records with 0, partial, and edge-case diffs', () => {
    const rand = createRng(99)
    const n = 300
    const stored = buildFleet(n, rand)
    // Add an empty group + stale activeTabId + an unowned empty workspace to exercise round-trip normalization.
    stored.tabGroups![key(10)] = [
      ...stored.tabGroups![key(10)]!,
      { id: 'empty-g', worktreeId: key(10), activeTabId: 'missing-tab', tabOrder: [] }
    ]
    stored.tabGroups![key(11)]![0]!.activeTabId = 'stale-tab-id'
    stored.tabGroups![key(11)]![0]!.recentTabIds = ['stale-tab-id', 't11']
    delete stored.tabsByWorktree[key(12)]
    const allKeys = Array.from({ length: n }, (_, i) => key(i))
    const baseRecord = windowViewRecordOf(LOCAL_EXECUTION_HOST_ID, stored, allKeys)

    // 1) Unchanged full-partition record (with empty group / stale activeTabId normalization)
    const unchangedActual = windowViewPatchForMain(stored, {}, LOCAL_EXECUTION_HOST_ID, baseRecord)
    const unchangedExpected = referencePatch(stored, {}, LOCAL_EXECUTION_HOST_ID, baseRecord)
    expect(unchangedActual.patch).toEqual(unchangedExpected.patch)
    expect(unchangedActual.unkept).toEqual(unchangedExpected.unkept)
    expect(normalizeTouched(unchangedActual.touched)).toEqual(
      normalizeTouched(unchangedExpected.touched)
    )

    // 2) Full-partition record with 2 changed workspaces, a window-only tab, an unheld workspace, and a visited owner
    const partialRecord: WindowViewRecord = {
      ...baseRecord,
      workspaces: [...allKeys, 'repo-1::/fleet/unheld'],
      groups: {
        ...baseRecord.groups,
        'repo-1::/fleet/unheld': { gu: { activeTabId: 'tu' } }
      },
      panes: {
        ...baseRecord.panes,
        t3: { activeLeafId: leaf(10003), expandedLeafId: leaf(10003) },
        t4: { activeLeafId: 'nonexistent-leaf', expandedLeafId: null },
        'window-only-tab': { activeLeafId: leaf(88888), expandedLeafId: null }
      }
    }
    const patchInput: WorkspaceSessionPatch = {
      lastVisitedAtByWorktreeId: { [key(12)]: 1_700_000_000_000 }
    }
    const partialActual = windowViewPatchForMain(
      stored,
      patchInput,
      LOCAL_EXECUTION_HOST_ID,
      partialRecord
    )
    const partialExpected = referencePatch(
      stored,
      patchInput,
      LOCAL_EXECUTION_HOST_ID,
      partialRecord
    )
    expect(partialActual.patch).toEqual(partialExpected.patch)
    expect(partialActual.unkept).toEqual(partialExpected.unkept)
    expect(normalizeTouched(partialActual.touched)).toEqual(
      normalizeTouched(partialExpected.touched)
    )

    // 3) Record carrying a map entry for a workspace outside `record.workspaces` (must bail to full save)
    const subsetKeys = allKeys.slice(0, 120)
    const subsetRecord: WindowViewRecord = {
      ...windowViewRecordOf(LOCAL_EXECUTION_HOST_ID, stored, subsetKeys),
      panes: {
        ...windowViewRecordOf(LOCAL_EXECUTION_HOST_ID, stored, subsetKeys).panes,
        t250: { activeLeafId: leaf(10250), expandedLeafId: null }
      }
    }
    const foreignKeyActual = windowViewPatchForMain(
      stored,
      {},
      LOCAL_EXECUTION_HOST_ID,
      subsetRecord
    )
    const foreignKeyExpected = referencePatch(stored, {}, LOCAL_EXECUTION_HOST_ID, subsetRecord)
    expect(foreignKeyActual.patch).toEqual(foreignKeyExpected.patch)
    expect(foreignKeyActual.unkept).toEqual(foreignKeyExpected.unkept)
    expect(normalizeTouched(foreignKeyActual.touched)).toEqual(
      normalizeTouched(foreignKeyExpected.touched)
    )

    // 4) Visit-only full-partition record (no view/fact maps): with and without a missing terminalRowOwner
    const visitOnlyRecord: WindowViewRecord = { workspaces: allKeys }
    const visitNoopActual = windowViewPatchForMain(
      stored,
      { lastVisitedAtByWorktreeId: { [key(0)]: 1_700_000_000_001 } },
      LOCAL_EXECUTION_HOST_ID,
      visitOnlyRecord
    )
    const visitNoopExpected = referencePatch(
      stored,
      { lastVisitedAtByWorktreeId: { [key(0)]: 1_700_000_000_001 } },
      LOCAL_EXECUTION_HOST_ID,
      visitOnlyRecord
    )
    expect(visitNoopActual.patch).toEqual(visitNoopExpected.patch)
    expect(visitNoopActual.unkept).toEqual(visitNoopExpected.unkept)
    expect(normalizeTouched(visitNoopActual.touched)).toEqual(
      normalizeTouched(visitNoopExpected.touched)
    )

    const visitMissingOwnerActual = windowViewPatchForMain(
      stored,
      patchInput,
      LOCAL_EXECUTION_HOST_ID,
      visitOnlyRecord
    )
    const visitMissingOwnerExpected = referencePatch(
      stored,
      patchInput,
      LOCAL_EXECUTION_HOST_ID,
      visitOnlyRecord
    )
    expect(visitMissingOwnerActual.patch).toEqual(visitMissingOwnerExpected.patch)
    expect(visitMissingOwnerActual.unkept).toEqual(visitMissingOwnerExpected.unkept)
    expect(normalizeTouched(visitMissingOwnerActual.touched)).toEqual(
      normalizeTouched(visitMissingOwnerExpected.touched)
    )
  })
})
