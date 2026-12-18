// Coalesce partial partition reloads and defer large partition map copies until `loaded` is read.

import type { ReverseIndexedMap } from '../../../../shared/collections/reverse-indexed-map'
import type {
  DesktopLayoutView,
  LayoutContentFacts
} from '../../../../shared/workspace-layout/persistence/workspace-layout-beside'
import {
  sharedLeafOf,
  sharedRowOf
} from '../../../../shared/workspace-layout/persistence/workspace-layout-load-slice'
import type { LoadedWorkspaceLayoutRead } from '../../../../shared/workspace-layout/persistence/workspace-layout-load-types'
import { collectLayoutLeafIdsInOrder } from '../../../../shared/workspace-layout/terminal-topology/terminal-pane-tree'
import type { WorkspaceLayout } from '../../../../shared/workspace-layout/workspace-layout-model'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import {
  collectSubsumed,
  mergePartitionSlice,
  recordPartialReloadDelta,
  type PartitionMergeSlice
} from './workspace-layout-partition-merge'

const EMPTY_SUBSUMED: ReadonlyMap<string, string> = new Map()

export type WorkspacePartialSlice = {
  workspace: WorkspaceLayout
  groups?: DesktopLayoutView['groups'][string]
  lastFocusedAt?: DesktopLayoutView['lastFocusedAt'][string]
  editorDrafts?: DesktopLayoutView['editorDrafts'][string]
  tabLabels?: LayoutContentFacts['tabLabels'][string]
  browserTabs?: LayoutContentFacts['browserTabs'][string]
  panes: ReadonlyMap<string, DesktopLayoutView['panes'][string]>
  terminalRows: ReadonlyMap<string, LayoutContentFacts['terminalRows'][string]>
  scrollback: ReadonlyMap<string, LayoutContentFacts['scrollback'][string]>
}

export type PartitionRefs = {
  byKey: ReverseIndexedMap<string, ReadonlySet<string>, string>
  /** Partition order as of the last whole load or tied reload, and map membership. */
  rank: Map<string, number>
  membership: Map<string, number>
  subsumedByKey: Map<string, ReadonlyMap<string, string>>
  /** Saved workspaces holding at least one transient content tab (diff/conflict/check-details/git-graph/html-preview). */
  transientTabKeys: Set<string>
  /** True when `loaded.layout.workspaces` carries unranked lone-chooser keys after ranked keys. */
  hasUnrankedWorkspaces: boolean
}

export type PendingPartitionMerge = {
  baseLoaded: LoadedWorkspaceLayoutRead
  session: WorkspaceSessionState
  byKey: Map<string, WorkspacePartialSlice | null>
  removedRows: Set<string>
  removedLeaves: Set<string>
  moved: boolean
  viewDeltaKeys?: Set<string>
}

export type PartitionLoad = {
  readonly loaded: LoadedWorkspaceLayoutRead
  /** Absent when no part of the partition can reload alone. */
  refs?: PartitionRefs
  /** Pending partial reloads coalesced and materialized on first `loaded` access. */
  pending?: PendingPartitionMerge
}

function assemblePendingSlice(byKey: ReadonlyMap<string, WorkspacePartialSlice | null>): {
  keys: string[]
  slice: PartitionMergeSlice
} {
  const keys: string[] = []
  const workspaces: Record<string, WorkspaceLayout> = {}
  const groups: DesktopLayoutView['groups'] = {}
  const lastFocusedAt: DesktopLayoutView['lastFocusedAt'] = {}
  const panes: DesktopLayoutView['panes'] = {}
  const editorDrafts: DesktopLayoutView['editorDrafts'] = {}
  const tabLabels: LayoutContentFacts['tabLabels'] = {}
  const terminalRows: LayoutContentFacts['terminalRows'] = {}
  const scrollback: LayoutContentFacts['scrollback'] = {}
  const browserTabs: LayoutContentFacts['browserTabs'] = {}
  for (const [key, entry] of byKey) {
    keys.push(key)
    if (!entry) {
      continue
    }
    workspaces[key] = entry.workspace
    if (entry.groups) {
      groups[key] = entry.groups
    }
    if (entry.lastFocusedAt) {
      lastFocusedAt[key] = entry.lastFocusedAt
    }
    if (entry.editorDrafts) {
      editorDrafts[key] = entry.editorDrafts
    }
    if (entry.tabLabels) {
      tabLabels[key] = entry.tabLabels
    }
    if (entry.browserTabs) {
      browserTabs[key] = entry.browserTabs
    }
    for (const [rowId, paneView] of entry.panes) {
      panes[rowId] = paneView
    }
    for (const [rowId, rowFacts] of entry.terminalRows) {
      terminalRows[rowId] = rowFacts
    }
    for (const [leafId, sb] of entry.scrollback) {
      scrollback[leafId] = sb
    }
  }
  return {
    keys,
    slice: {
      workspaces,
      desktopView: { groups, lastFocusedAt, panes, editorDrafts },
      facts: { tabLabels, terminalRows, scrollback, browserTabs }
    }
  }
}

export function makeDeferredPartitionLoad(
  refs: PartitionRefs,
  pending: PendingPartitionMerge
): PartitionLoad {
  let materialized: LoadedWorkspaceLayoutRead | null = null
  const load: PartitionLoad = {
    refs,
    pending,
    get loaded(): LoadedWorkspaceLayoutRead {
      if (materialized) {
        return materialized
      }
      const merge = load.pending!
      const currentRefs = load.refs!
      const { keys, slice } = assemblePendingSlice(merge.byKey)
      const allSubsumed =
        currentRefs.subsumedByKey.size === 0
          ? null
          : collectSubsumed(EMPTY_SUBSUMED, currentRefs.subsumedByKey)
      const merged = mergePartitionSlice(
        merge.baseLoaded,
        slice,
        merge.session,
        keys,
        [...merge.removedRows],
        [...merge.removedLeaves],
        merge.moved ? currentRefs.rank : null,
        allSubsumed
      )
      const deltaKeys =
        merge.viewDeltaKeys && merge.viewDeltaKeys.size > 0
          ? [...new Set([...keys, ...merge.viewDeltaKeys])]
          : keys
      recordPartialReloadDelta(merged, {
        previous: merge.baseLoaded,
        keys: deltaKeys,
        moved: merge.moved
      })
      materialized = merged
      load.pending = undefined
      return merged
    }
  }
  return load
}

export function extractWorkspaceSlice(
  key: string,
  workspace: WorkspaceLayout,
  part: LoadedWorkspaceLayoutRead
): WorkspacePartialSlice {
  const panes = new Map<string, DesktopLayoutView['panes'][string]>()
  const terminalRows = new Map<string, LayoutContentFacts['terminalRows'][string]>()
  const scrollback = new Map<string, LayoutContentFacts['scrollback'][string]>()
  for (const tab of workspace.tabs) {
    if (tab.kind !== 'terminal') {
      continue
    }
    const paneView = part.desktopView.panes[tab.entityId]
    if (paneView) {
      panes.set(tab.entityId, paneView)
    }
    const rowFacts = part.facts.terminalRows[tab.entityId]
    if (rowFacts) {
      terminalRows.set(tab.entityId, rowFacts)
    }
    for (const leafId of collectLayoutLeafIdsInOrder(tab.panes.root)) {
      const sb = part.facts.scrollback[leafId]
      if (sb) {
        scrollback.set(leafId, sb)
      }
    }
  }
  return {
    workspace,
    ...(part.desktopView.groups[key] ? { groups: part.desktopView.groups[key] } : {}),
    ...(part.desktopView.lastFocusedAt[key]
      ? { lastFocusedAt: part.desktopView.lastFocusedAt[key] }
      : {}),
    ...(part.desktopView.editorDrafts[key]
      ? { editorDrafts: part.desktopView.editorDrafts[key] }
      : {}),
    ...(part.facts.tabLabels[key] ? { tabLabels: part.facts.tabLabels[key] } : {}),
    ...(part.facts.browserTabs[key] ? { browserTabs: part.facts.browserTabs[key] } : {}),
    panes,
    terminalRows,
    scrollback
  }
}

export function buildPendingMerge(
  previous: PartitionLoad,
  session: WorkspaceSessionState,
  slicesByKey: ReadonlyMap<string, WorkspacePartialSlice | null>,
  previousRefs: ReverseIndexedMap<string, ReadonlySet<string>, string>,
  moved: boolean,
  viewOnlyKeys?: readonly string[]
): PendingPartitionMerge {
  const basePending = previous.pending
  const baseLoaded = basePending ? basePending.baseLoaded : previous.loaded
  const byKey = basePending
    ? new Map(basePending.byKey)
    : new Map<string, WorkspacePartialSlice | null>()
  const removedRows = basePending ? new Set(basePending.removedRows) : new Set<string>()
  const removedLeaves = basePending ? new Set(basePending.removedLeaves) : new Set<string>()
  let viewDeltaKeys = basePending?.viewDeltaKeys ? new Set(basePending.viewDeltaKeys) : undefined
  if (viewOnlyKeys && viewOnlyKeys.length > 0) {
    viewDeltaKeys ??= new Set<string>()
    for (const key of viewOnlyKeys) {
      viewDeltaKeys.add(key)
    }
  }
  for (const [key, slice] of slicesByKey) {
    if (!byKey.has(key)) {
      for (const ref of previousRefs.get(key) ?? []) {
        const row = sharedRowOf(ref)
        const leaf = sharedLeafOf(ref)
        if (row !== null) {
          removedRows.add(row)
        } else if (leaf !== null) {
          removedLeaves.add(leaf)
        }
      }
    }
    byKey.set(key, slice)
  }
  return {
    baseLoaded,
    session,
    byKey,
    removedRows,
    removedLeaves,
    moved: (basePending?.moved ?? false) || moved,
    ...(viewDeltaKeys ? { viewDeltaKeys } : {})
  }
}

/** Read one workspace's saved editor drafts without materializing pending full-partition map copies. */
export function editorDraftsFromPartitionLoad(
  load: PartitionLoad,
  key: string
): DesktopLayoutView['editorDrafts'][string] | undefined {
  if (load.pending) {
    return load.pending.byKey.has(key)
      ? load.pending.byKey.get(key)?.editorDrafts
      : load.pending.baseLoaded.desktopView.editorDrafts[key]
  }
  return load.loaded.desktopView.editorDrafts[key]
}

/** Read one workspace's saved browser tab facts without materializing pending full-partition map copies. */
export function browserTabsFromPartitionLoad(
  load: PartitionLoad,
  key: string
): LayoutContentFacts['browserTabs'][string] | undefined {
  if (load.pending) {
    return load.pending.byKey.has(key)
      ? load.pending.byKey.get(key)?.browserTabs
      : load.pending.baseLoaded.facts.browserTabs[key]
  }
  return load.loaded.facts.browserTabs[key]
}
