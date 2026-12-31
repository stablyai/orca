// Project a clean sliced command commit directly from committed.model + stored beside records, skipping slice + structuredClone + full Loader reload.

import type { WorkspaceSessionPartitionId } from '#shared/workspace-session/teammate-homes-session-partition'
import { editorFileKey } from '#shared/workspace-layout/editor-tabs/workspace-layout-editor-tab-file'
import type {
  DesktopLayoutView,
  LayoutContentFacts
} from '#shared/workspace-layout/persistence/workspace-layout-beside'
import {
  addLoadedShareRefs,
  storedShareRefs,
  workspaceMembership
} from '#shared/workspace-layout/persistence/workspace-layout-load-slice'
import { loadEditorViews } from '#shared/workspace-layout/persistence/workspace-layout-load-workspace'
import type { WorkspaceLayoutLoadContext } from '#shared/workspace-layout/persistence/workspace-layout-load-types'
import {
  readStoredBrowserTabState,
  readStoredEditorDraft,
  readStoredGroupViews,
  readStoredPaneScrollback,
  readStoredTerminalRowFacts
} from '#shared/workspace-layout/persistence/workspace-layout-stored-views'
import { collectLayoutLeafIdsInOrder } from '#shared/workspace-layout/terminal-topology/terminal-pane-tree'
import {
  tabsInOrder,
  type LayoutLeaf,
  type LayoutTab,
  type WorkspaceLayout
} from '#shared/workspace-layout/workspace-layout-model'
import { pruneGroupLayout } from '#shared/workspace-session/workspace-session-terminal-tab-close'
import type {
  PersistedOpenFile,
  WorkspaceSessionState
} from '#shared/workspace-session/workspace-session-state-types'
import type { BrowserWorkspace } from '#shared/browser/workspaces/browser-workspace-types'
import type { Tab } from '#shared/workspace-layout/tab-groups/tab-types'
import type { TerminalLayoutSnapshot } from '#shared/workspace-layout/terminal-tab-types'
import { committedSliceFor } from '../../../persistence/terminal-topology/pane-admission/committed-slice-projection'
import type { PartitionRefs, WorkspacePartialSlice } from './deferred-partition-merge'

function hasExternalSharer(
  refs: PartitionRefs,
  candidates: Iterable<string>,
  sliceKeySet: ReadonlySet<string>
): boolean {
  for (const ref of candidates) {
    for (const sharer of refs.byKey.keysFor(ref)) {
      if (!sliceKeySet.has(sharer)) {
        return true
      }
    }
  }
  return false
}

type DirectSliceProjection = {
  keys: readonly string[]
  workspaces: ReadonlyMap<string, WorkspaceLayout>
  slices: ReadonlyMap<string, WorkspacePartialSlice>
  nextRefs: ReadonlyMap<string, ReadonlySet<string>>
}

const hasEntries = (record: object): boolean => Object.keys(record).length > 0

type ClaimedPanes = { leafIds: Set<string>; ptyIds: Set<string> }

function canProjectPanes(leafIds: readonly string[], stored: TerminalLayoutSnapshot): boolean {
  // The full load decides whether a lone pane's title only repeats the tab name.
  if (stored.root?.type === 'leaf' && stored.titlesByLeafId?.[stored.root.leafId] !== undefined) {
    return false
  }
  const storedLeafIds = collectLayoutLeafIdsInOrder(stored.root)
  return (
    leafIds.length === storedLeafIds.length &&
    leafIds.every((leafId, index) => leafId === storedLeafIds[index])
  )
}

/** Null when one of these panes or its terminal is already claimed in this slice. */
function claimPaneLeaves(
  leafIds: readonly string[],
  committedLeaves: WorkspaceLayout['leaves'],
  context: WorkspaceLayoutLoadContext,
  claimed: ClaimedPanes
): Record<string, LayoutLeaf> | null {
  const leaves: Record<string, LayoutLeaf> = {}
  for (const leafId of leafIds) {
    const committedLeaf = committedLeaves?.[leafId]
    const ptyId = committedLeaf?.ptyId
    if (claimed.leafIds.has(leafId) || (ptyId !== undefined && claimed.ptyIds.has(ptyId))) {
      return null
    }
    claimed.leafIds.add(leafId)
    if (ptyId !== undefined) {
      claimed.ptyIds.add(ptyId)
    }
    const ptyGeneration = context.ptyGenerationOf?.(leafId)
    const leaf = ptyGeneration !== undefined ? { ...committedLeaf, ptyGeneration } : committedLeaf
    if (leaf && hasEntries(leaf)) {
      leaves[leafId] = leaf
    }
  }
  return leaves
}

type ProjectedTabs = Pick<
  WorkspacePartialSlice,
  'lastFocusedAt' | 'tabLabels' | 'panes' | 'terminalRows' | 'scrollback'
> & { leaves: Record<string, LayoutLeaf> }

/** Null when the stored tab bar, terminal rows or splits differ from the committed tabs, or a pane is used twice. */
function projectTabs(
  key: string,
  tabs: readonly LayoutTab[],
  entries: readonly Tab[],
  committedLeaves: WorkspaceLayout['leaves'],
  session: WorkspaceSessionState,
  context: WorkspaceLayoutLoadContext,
  claimed: ClaimedPanes
): ProjectedTabs | null {
  const rows = session.tabsByWorktree?.[key] ?? []
  const rowById = new Map(rows.map((row) => [row.id, row]))
  if (rowById.size !== rows.length) {
    return null
  }
  const panes = new Map<string, DesktopLayoutView['panes'][string]>()
  const terminalRows = new Map<string, LayoutContentFacts['terminalRows'][string]>()
  const scrollback = new Map<string, LayoutContentFacts['scrollback'][string]>()
  const leaves: Record<string, LayoutLeaf> = {}
  const lastFocusedAt: DesktopLayoutView['lastFocusedAt'][string] = {}
  const tabLabels: LayoutContentFacts['tabLabels'][string] = {}
  for (const [index, tab] of tabs.entries()) {
    const entry = entries[index]!
    // Reject rewritten entityIds (e.g. check-details owner-scope rewrite from held views) so base loads stay name-based.
    if (
      entry.id !== tab.id ||
      entry.entityId !== tab.entityId ||
      (entry.contentType === 'terminal') !== (tab.kind === 'terminal')
    ) {
      return null
    }
    if (entry.lastFocusedAt !== undefined) {
      lastFocusedAt[entry.id] = entry.lastFocusedAt
    }
    if (tab.kind !== 'terminal') {
      tabLabels[entry.id] = entry.label
      continue
    }
    const row = rowById.get(tab.entityId)
    const layout = session.terminalLayoutsByTabId?.[tab.entityId]
    const leafIds = collectLayoutLeafIdsInOrder(tab.panes.root)
    if (!row || !layout || !canProjectPanes(leafIds, layout)) {
      return null
    }
    const tabLeaves = claimPaneLeaves(leafIds, committedLeaves, context, claimed)
    if (!tabLeaves) {
      return null
    }
    Object.assign(leaves, tabLeaves)
    panes.set(row.id, {
      activeLeafId: layout.activeLeafId,
      expandedLeafId: layout.expandedLeafId
    })
    terminalRows.set(row.id, readStoredTerminalRowFacts(row, entry))
    for (const leafId of leafIds) {
      const paneScrollback = readStoredPaneScrollback(layout, leafId)
      if (paneScrollback) {
        scrollback.set(leafId, paneScrollback)
      }
    }
  }
  if (terminalRows.size !== rows.length) {
    return null
  }
  return {
    ...(hasEntries(lastFocusedAt) ? { lastFocusedAt } : {}),
    ...(hasEntries(tabLabels) ? { tabLabels } : {}),
    panes,
    terminalRows,
    scrollback,
    leaves
  }
}

/** Null when a stored browser tab has no committed tab. */
function projectBrowserTabs(
  stored: readonly BrowserWorkspace[],
  tabs: readonly LayoutTab[]
): LayoutContentFacts['browserTabs'][string] | null {
  const browserIds = new Set(tabs.flatMap((tab) => (tab.kind === 'browser' ? [tab.entityId] : [])))
  const browserTabs: LayoutContentFacts['browserTabs'][string] = {}
  for (const browserTab of stored) {
    if (!browserIds.has(browserTab.id)) {
      return null
    }
    browserTabs[browserTab.id] = readStoredBrowserTabState(browserTab)
  }
  return browserTabs
}

function readEditorDrafts(
  files: readonly PersistedOpenFile[]
): DesktopLayoutView['editorDrafts'][string] {
  const drafts: DesktopLayoutView['editorDrafts'][string] = {}
  for (const file of files) {
    const draft = readStoredEditorDraft(file)
    if (draft) {
      drafts[editorFileKey(file)] = draft
    }
  }
  return drafts
}

/** Null when the committed workspace or what is stored beside it needs the full load to sort out. */
function projectCommittedWorkspace(
  key: string,
  committedWorkspace: WorkspaceLayout,
  session: WorkspaceSessionState,
  context: WorkspaceLayoutLoadContext,
  claimed: ClaimedPanes
): WorkspacePartialSlice | null {
  const tabs = tabsInOrder(committedWorkspace)
  const entries = session.unifiedTabs?.[key] ?? []
  if (
    committedWorkspace.groups.some((group) => group.tabOrder.length === 0) ||
    tabs.length !== committedWorkspace.tabs.length ||
    entries.length !== tabs.length
  ) {
    return null
  }
  const editorViews = loadEditorViews({ context, key }, tabs)
  if (editorViews && tabs.some((tab) => tab.kind === 'check-details')) {
    return null
  }
  const projectedTabs = projectTabs(
    key,
    tabs,
    entries,
    committedWorkspace.leaves,
    session,
    context,
    claimed
  )
  const openFiles = session.openFilesByWorktree?.[key]
  const storedBrowserTabs = session.browserTabsByWorktree?.[key]
  const hasPreviewTab = tabs.some((tab) => tab.kind === 'editor' && tab.isPreview)
  if (
    !projectedTabs ||
    (openFiles !== undefined) !== (committedWorkspace.editorFiles !== undefined) ||
    (storedBrowserTabs !== undefined) !== (committedWorkspace.browserTabs !== undefined) ||
    (hasPreviewTab && openFiles?.some((file) => file.isPreview !== true))
  ) {
    return null
  }
  const browserTabs = projectBrowserTabs(storedBrowserTabs ?? [], tabs)
  if (!browserTabs) {
    return null
  }
  const editorDrafts = readEditorDrafts(openFiles ?? [])
  const groups: DesktopLayoutView['groups'][string] = {}
  readStoredGroupViews(session.tabGroups?.[key] ?? [], new Map(), groups)
  const groupLayout = pruneGroupLayout(
    session.tabGroupLayouts?.[key],
    new Set(committedWorkspace.groups.map((group) => group.id))
  )
  const { leaves, ...tabSlice } = projectedTabs
  const workspace: WorkspaceLayout = {
    worktreeId: committedWorkspace.worktreeId,
    tabs,
    groups: committedWorkspace.groups,
    ...(groupLayout ? { groupLayout } : {}),
    ...(committedWorkspace.editorFiles ? { editorFiles: committedWorkspace.editorFiles } : {}),
    ...(committedWorkspace.browserTabs ? { browserTabs: committedWorkspace.browserTabs } : {}),
    ...(editorViews ? { editorViews } : {}),
    ...(hasEntries(leaves) ? { leaves } : {}),
    ...(committedWorkspace.closedTerminalTabs && hasEntries(committedWorkspace.closedTerminalTabs)
      ? { closedTerminalTabs: committedWorkspace.closedTerminalTabs }
      : {})
  }
  return {
    workspace,
    ...(hasEntries(groups) ? { groups } : {}),
    ...(hasEntries(editorDrafts) ? { editorDrafts } : {}),
    ...(hasEntries(browserTabs) ? { browserTabs } : {}),
    ...tabSlice
  }
}

/**
 * Project directly from committed.model + beside records for a clean sliced command commit,
 * returning null whenever any edge case requires the full Loader path.
 */
export function projectCommittedSliceRecords(
  hostId: WorkspaceSessionPartitionId,
  refs: PartitionRefs,
  session: WorkspaceSessionState,
  written: ReadonlySet<string>,
  context: WorkspaceLayoutLoadContext
): DirectSliceProjection | null {
  const committed = committedSliceFor(session)
  if (
    !committed ||
    committed.hostId !== hostId ||
    committed.sliceKeys.length === 0 ||
    written.size === 0
  ) {
    return null
  }
  const sliceKeySet = new Set(committed.sliceKeys)
  if ([...written].some((key) => !sliceKeySet.has(key))) {
    return null
  }
  const storedByKey = new Map<string, Set<string>>()
  for (const key of committed.sliceKeys) {
    const stored = storedShareRefs(session, key)
    if (
      (context.emptyGroupsOf?.(key)?.length ?? 0) > 0 ||
      !refs.rank.has(key) ||
      refs.subsumedByKey.has(key) ||
      workspaceMembership(session, key) !== refs.membership.get(key) ||
      !stored ||
      hasExternalSharer(refs, refs.byKey.get(key) ?? [], sliceKeySet) ||
      hasExternalSharer(refs, stored.refs, sliceKeySet)
    ) {
      return null
    }
    storedByKey.set(key, stored.refs)
  }
  const keys =
    committed.sliceKeys.length <= 1
      ? [...committed.sliceKeys]
      : [...committed.sliceKeys].sort((left, right) => refs.rank.get(left)! - refs.rank.get(right)!)
  const claimed: ClaimedPanes = { leafIds: new Set(), ptyIds: new Set() }
  const slices = new Map<string, WorkspacePartialSlice>()
  const workspaces = new Map<string, WorkspaceLayout>()
  const nextRefs = new Map<string, ReadonlySet<string>>()
  for (const key of keys) {
    const committedWorkspace = committed.model.workspaces[key]
    const slice = committedWorkspace
      ? projectCommittedWorkspace(key, committedWorkspace, session, context, claimed)
      : null
    if (!slice) {
      return null
    }
    const all = addLoadedShareRefs(slice.workspace, storedByKey.get(key)!)
    if (hasExternalSharer(refs, all, sliceKeySet)) {
      return null
    }
    nextRefs.set(key, all)
    workspaces.set(key, slice.workspace)
    slices.set(key, slice)
  }
  return { keys, workspaces, slices, nextRefs }
}
