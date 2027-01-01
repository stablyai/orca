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

type ClaimedPanes = { leafIds: Set<string>; ptyIds: Set<string> }

/** Only the full load decides whether a lone pane's title just repeats the tab name. */
function hasLonePaneTitle({ root, titlesByLeafId }: TerminalLayoutSnapshot): boolean {
  return root?.type === 'leaf' && titlesByLeafId?.[root.leafId] !== undefined
}

function sameOrder(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index])
}

/** Adds the panes to `into`; false when one of them or its terminal is already claimed in this slice. */
function addPanes(
  leafIds: readonly string[],
  stored: TerminalLayoutSnapshot,
  committedLeaves: WorkspaceLayout['leaves'],
  context: WorkspaceLayoutLoadContext,
  claimed: ClaimedPanes,
  into: {
    leaves: Record<string, LayoutLeaf>
    scrollback: Map<string, LayoutContentFacts['scrollback'][string]>
  }
): boolean {
  for (const leafId of leafIds) {
    const committedLeaf = committedLeaves?.[leafId]
    const ptyId = committedLeaf?.ptyId
    if (claimed.leafIds.has(leafId) || (ptyId !== undefined && claimed.ptyIds.has(ptyId))) {
      return false
    }
    claimed.leafIds.add(leafId)
    if (ptyId !== undefined) {
      claimed.ptyIds.add(ptyId)
    }
    const ptyGeneration = context.ptyGenerationOf?.(leafId)
    const leaf = ptyGeneration !== undefined ? { ...committedLeaf, ptyGeneration } : committedLeaf
    if (leaf && Object.keys(leaf).length > 0) {
      into.leaves[leafId] = leaf
    }
    const paneScrollback = readStoredPaneScrollback(stored, leafId)
    if (paneScrollback) {
      into.scrollback.set(leafId, paneScrollback)
    }
  }
  return true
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
  let lastFocusedAt: ProjectedTabs['lastFocusedAt']
  let tabLabels: ProjectedTabs['tabLabels']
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
      lastFocusedAt ??= {}
      lastFocusedAt[entry.id] = entry.lastFocusedAt
    }
    if (tab.kind !== 'terminal') {
      tabLabels ??= {}
      tabLabels[entry.id] = entry.label
      continue
    }
    const row = rowById.get(tab.entityId)
    const layout = session.terminalLayoutsByTabId?.[tab.entityId]
    if (!row || !layout || hasLonePaneTitle(layout)) {
      return null
    }
    const leafIds = collectLayoutLeafIdsInOrder(tab.panes.root)
    if (
      !sameOrder(leafIds, collectLayoutLeafIdsInOrder(layout.root)) ||
      !addPanes(leafIds, layout, committedLeaves, context, claimed, { leaves, scrollback })
    ) {
      return null
    }
    panes.set(row.id, {
      activeLeafId: layout.activeLeafId,
      expandedLeafId: layout.expandedLeafId
    })
    terminalRows.set(row.id, readStoredTerminalRowFacts(row, entry))
  }
  if (terminalRows.size !== rows.length) {
    return null
  }
  return {
    ...(lastFocusedAt ? { lastFocusedAt } : {}),
    ...(tabLabels ? { tabLabels } : {}),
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

/** Undefined without drafts; null when a preview tab is open beside a file that is not a preview. */
function projectEditorDrafts(
  files: readonly PersistedOpenFile[],
  tabs: readonly LayoutTab[]
): DesktopLayoutView['editorDrafts'][string] | undefined | null {
  let drafts: DesktopLayoutView['editorDrafts'][string] | undefined
  for (const file of files) {
    if (file.isPreview !== true && tabs.some((tab) => tab.kind === 'editor' && tab.isPreview)) {
      return null
    }
    const draft = readStoredEditorDraft(file)
    if (draft) {
      drafts ??= {}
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
  if (committedWorkspace.groups.some((group) => group.tabOrder.length === 0)) {
    return null
  }
  const tabs = tabsInOrder(committedWorkspace)
  const entries = session.unifiedTabs?.[key] ?? []
  if (tabs.length !== committedWorkspace.tabs.length || entries.length !== tabs.length) {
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
  if (
    !projectedTabs ||
    (openFiles !== undefined) !== (committedWorkspace.editorFiles !== undefined) ||
    (storedBrowserTabs !== undefined) !== (committedWorkspace.browserTabs !== undefined)
  ) {
    return null
  }
  const editorDrafts = projectEditorDrafts(openFiles ?? [], tabs)
  if (editorDrafts === null) {
    return null
  }
  const browserTabs = storedBrowserTabs?.length
    ? projectBrowserTabs(storedBrowserTabs, tabs)
    : undefined
  if (browserTabs === null) {
    return null
  }
  const storedGroups = session.tabGroups?.[key] ?? []
  const groups: DesktopLayoutView['groups'][string] = {}
  readStoredGroupViews(storedGroups, new Map(), groups)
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
    ...(Object.keys(leaves).length > 0 ? { leaves } : {}),
    ...(committedWorkspace.closedTerminalTabs &&
    Object.keys(committedWorkspace.closedTerminalTabs).length > 0
      ? { closedTerminalTabs: committedWorkspace.closedTerminalTabs }
      : {})
  }
  return {
    workspace,
    ...(storedGroups.length > 0 ? { groups } : {}),
    ...(editorDrafts ? { editorDrafts } : {}),
    ...(browserTabs ? { browserTabs } : {}),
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
