// Project a clean sliced command commit directly from committed.model + stored beside records, skipping slice + structuredClone + full Loader reload.

import type { WorkspaceSessionPartitionId } from '../../../../shared/workspace-session/teammate-homes-session-partition'
import { editorFileKey } from '../../../../shared/workspace-layout/editor-tabs/workspace-layout-editor-tab-file'
import type {
  DesktopLayoutView,
  LayoutContentFacts
} from '../../../../shared/workspace-layout/persistence/workspace-layout-beside'
import {
  addLoadedShareRefs,
  storedShareRefs,
  workspaceMembership
} from '../../../../shared/workspace-layout/persistence/workspace-layout-load-slice'
import { loadEditorViews } from '../../../../shared/workspace-layout/persistence/workspace-layout-load-workspace'
import type { WorkspaceLayoutLoadContext } from '../../../../shared/workspace-layout/persistence/workspace-layout-load-types'
import {
  readStoredBrowserTabState,
  readStoredEditorDraft,
  readStoredGroupViews,
  readStoredPaneScrollback,
  readStoredTerminalRowFacts
} from '../../../../shared/workspace-layout/persistence/workspace-layout-stored-views'
import { collectLayoutLeafIdsInOrder } from '../../../../shared/workspace-layout/terminal-topology/terminal-pane-tree'
import {
  tabsInOrder,
  type LayoutLeaf,
  type WorkspaceLayout
} from '../../../../shared/workspace-layout/workspace-layout-model'
import { pruneGroupLayout } from '../../../../shared/workspace-session/workspace-session-terminal-tab-close'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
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

export type DirectSliceProjection = {
  keys: readonly string[]
  workspaces: ReadonlyMap<string, WorkspaceLayout>
  slices: ReadonlyMap<string, WorkspacePartialSlice>
  nextRefs: ReadonlyMap<string, ReadonlySet<string>>
}

function projectCommittedWorkspace(
  key: string,
  rawWs: WorkspaceLayout,
  session: WorkspaceSessionState,
  context: WorkspaceLayoutLoadContext,
  seenLeaves: Set<string>,
  seenPtys: Set<string>
): WorkspacePartialSlice | null {
  if (rawWs.groups.some((group) => group.tabOrder.length === 0)) {
    return null
  }
  const tabs = tabsInOrder(rawWs)
  const unifiedEntries = session.unifiedTabs?.[key] ?? []
  if (tabs.length !== rawWs.tabs.length || unifiedEntries.length !== tabs.length) {
    return null
  }
  const editorViews = loadEditorViews({ context, key, session }, { ...rawWs, tabs })
  if (editorViews && tabs.some((tab) => tab.kind === 'check-details')) {
    return null
  }
  const rows = session.tabsByWorktree?.[key] ?? []
  const rowById = new Map(rows.map((row) => [row.id, row]))
  if (rowById.size !== rows.length) {
    return null
  }
  const panes = new Map<string, DesktopLayoutView['panes'][string]>()
  const terminalRows = new Map<string, LayoutContentFacts['terminalRows'][string]>()
  const scrollback = new Map<string, LayoutContentFacts['scrollback'][string]>()
  const nextLeaves: Record<string, LayoutLeaf> = {}
  let tabLabels: LayoutContentFacts['tabLabels'][string] | undefined
  let lastFocusedAt: DesktopLayoutView['lastFocusedAt'][string] | undefined

  for (let index = 0; index < tabs.length; index++) {
    const tab = tabs[index]!
    const entry = unifiedEntries[index]!
    // Reject rewritten entityIds (e.g. check-details owner-scope rewrite from held views) so base loads stay name-based.
    if (entry.id !== tab.id || entry.entityId !== tab.entityId) {
      return null
    }
    if (entry.lastFocusedAt !== undefined) {
      ;(lastFocusedAt ??= {})[entry.id] = entry.lastFocusedAt
    }
    if (tab.kind === 'terminal') {
      const row = rowById.get(entry.entityId)
      const layout = session.terminalLayoutsByTabId?.[tab.entityId]
      if (
        entry.contentType !== 'terminal' ||
        !row ||
        !layout ||
        (layout.root?.type === 'leaf' && layout.titlesByLeafId?.[layout.root.leafId] !== undefined)
      ) {
        return null
      }
      const tabLeaves = collectLayoutLeafIdsInOrder(tab.panes.root)
      const storedLeaves = collectLayoutLeafIdsInOrder(layout.root)
      if (
        tabLeaves.length !== storedLeaves.length ||
        tabLeaves.some((leafId, leafIdx) => leafId !== storedLeaves[leafIdx])
      ) {
        return null
      }
      panes.set(row.id, {
        activeLeafId: layout.activeLeafId,
        expandedLeafId: layout.expandedLeafId
      })
      terminalRows.set(row.id, readStoredTerminalRowFacts(row, entry))
      for (const leafId of tabLeaves) {
        if (seenLeaves.has(leafId)) {
          return null
        }
        seenLeaves.add(leafId)
        const rawLeaf = rawWs.leaves?.[leafId]
        if (rawLeaf?.ptyId !== undefined) {
          if (seenPtys.has(rawLeaf.ptyId)) {
            return null
          }
          seenPtys.add(rawLeaf.ptyId)
        }
        const generation = context.ptyGenerationOf?.(leafId)
        const leaf = generation !== undefined ? { ...rawLeaf, ptyGeneration: generation } : rawLeaf
        if (leaf && Object.keys(leaf).length > 0) {
          nextLeaves[leafId] = leaf
        }
        const sb = readStoredPaneScrollback(layout, leafId)
        if (sb) {
          scrollback.set(leafId, sb)
        }
      }
    } else {
      if (entry.contentType === 'terminal') {
        return null
      }
      ;(tabLabels ??= {})[entry.id] = entry.label
    }
  }
  const storedOpenFiles = session.openFilesByWorktree?.[key]
  const storedBrowsers = session.browserTabsByWorktree?.[key]
  if (
    terminalRows.size !== rows.length ||
    (storedOpenFiles !== undefined) !== (rawWs.editorFiles !== undefined) ||
    (storedBrowsers !== undefined) !== (rawWs.browserTabs !== undefined)
  ) {
    return null
  }
  let editorDrafts: DesktopLayoutView['editorDrafts'][string] | undefined
  for (const file of storedOpenFiles ?? []) {
    if (file.isPreview !== true && tabs.some((tab) => tab.kind === 'editor' && tab.isPreview)) {
      return null
    }
    const draft = readStoredEditorDraft(file)
    if (draft) {
      ;(editorDrafts ??= {})[editorFileKey(file)] = draft
    }
  }
  let browserTabs: LayoutContentFacts['browserTabs'][string] | undefined
  if (storedBrowsers && storedBrowsers.length > 0) {
    const browserIds = new Set(tabs.flatMap((t) => (t.kind === 'browser' ? [t.entityId] : [])))
    for (const bt of storedBrowsers) {
      if (!browserIds.has(bt.id)) {
        return null
      }
      ;(browserTabs ??= {})[bt.id] = readStoredBrowserTabState(bt)
    }
  }
  let groups: DesktopLayoutView['groups'][string] | undefined
  const storedGroups = session.tabGroups?.[key] ?? []
  if (storedGroups.length > 0) {
    groups = {}
    readStoredGroupViews(storedGroups, new Map(), groups)
  }
  const groupLayout = pruneGroupLayout(
    session.tabGroupLayouts?.[key],
    new Set(rawWs.groups.map((group) => group.id))
  )
  const workspace: WorkspaceLayout = {
    worktreeId: rawWs.worktreeId,
    tabs,
    groups: rawWs.groups,
    ...(groupLayout ? { groupLayout } : {}),
    ...(rawWs.editorFiles ? { editorFiles: rawWs.editorFiles } : {}),
    ...(rawWs.browserTabs ? { browserTabs: rawWs.browserTabs } : {}),
    ...(editorViews ? { editorViews } : {}),
    ...(Object.keys(nextLeaves).length > 0 ? { leaves: nextLeaves } : {}),
    ...(rawWs.closedTerminalTabs && Object.keys(rawWs.closedTerminalTabs).length > 0
      ? { closedTerminalTabs: rawWs.closedTerminalTabs }
      : {})
  }
  return {
    workspace,
    ...(groups ? { groups } : {}),
    ...(lastFocusedAt ? { lastFocusedAt } : {}),
    ...(editorDrafts ? { editorDrafts } : {}),
    ...(tabLabels ? { tabLabels } : {}),
    ...(browserTabs ? { browserTabs } : {}),
    panes,
    terminalRows,
    scrollback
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
  const seenLeaves = new Set<string>()
  const seenPtys = new Set<string>()
  const slices = new Map<string, WorkspacePartialSlice>()
  const workspaces = new Map<string, WorkspaceLayout>()
  const nextRefs = new Map<string, ReadonlySet<string>>()
  for (const key of keys) {
    const rawWs = committed.model.workspaces[key]
    const slice = rawWs
      ? projectCommittedWorkspace(key, rawWs, session, context, seenLeaves, seenPtys)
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
