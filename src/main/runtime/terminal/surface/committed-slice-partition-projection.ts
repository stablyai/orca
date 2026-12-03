// Project a clean sliced command commit directly from the session records it just wrote, skipping slice + structuredClone + Loader reload.

import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import type { ReverseIndexedMap } from '../../../../shared/collections/reverse-indexed-map'
import { editorFileKey } from '../../../../shared/workspace-layout/editor-tabs/workspace-layout-editor-tab-file'
import { pickStoredFields } from '../../../../shared/workspace-layout/persistence/stored-record-fields'
import type {
  DesktopLayoutView,
  LayoutContentFacts
} from '../../../../shared/workspace-layout/persistence/workspace-layout-beside'
import {
  loadedShareRefs,
  storedShareRefs,
  workspaceMembership
} from '../../../../shared/workspace-layout/persistence/workspace-layout-load-slice'
import {
  duplicateEditorTabAliases,
  loadContentTab,
  loadTerminalTab
} from '../../../../shared/workspace-layout/persistence/workspace-layout-load-tabs'
import {
  readStoredBrowserTabState,
  readStoredEditorDraft,
  readStoredGroupViews,
  readStoredPaneScrollback,
  readStoredTerminalRowFacts
} from '../../../../shared/workspace-layout/persistence/workspace-layout-stored-views'
import type { WorkspaceLayoutLoadContext } from '../../../../shared/workspace-layout/persistence/workspace-layout-load-types'
import { collectLayoutLeafIdsInOrder } from '../../../../shared/workspace-layout/terminal-topology/terminal-pane-tree'
import {
  tabsInOrder,
  type LayoutLeaf,
  type LayoutTab,
  type WorkspaceLayout
} from '../../../../shared/workspace-layout/workspace-layout-model'
import { pruneGroupLayout } from '../../../../shared/workspace-session/workspace-session-terminal-tab-close'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import { committedSliceFor } from '../../../persistence/terminal-topology/pane-admission/committed-slice-projection'

function hasExternalSharer(
  refs: PartitionRefsView,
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

export type PartitionRefsView = {
  byKey: ReverseIndexedMap<string, ReadonlySet<string>, string>
  rank: ReadonlyMap<string, number>
  membership: ReadonlyMap<string, number>
  subsumedByKey: ReadonlyMap<string, ReadonlyMap<string, string>>
}

export type DirectSliceProjection = {
  keys: readonly string[]
  workspaces: ReadonlyMap<string, WorkspaceLayout>
  slices: ReadonlyMap<string, WorkspacePartialSlice>
  nextRefs: ReadonlyMap<string, ReadonlySet<string>>
}

/**
 * Project directly from the records main's own sliced command just wrote into `session`,
 * returning null whenever any edge case requires the full Loader path.
 */
export function projectCommittedSliceRecords(
  hostId: ExecutionHostId,
  refs: PartitionRefsView,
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
  const storedByKey = new Map<string, ReadonlySet<string>>()
  for (const key of committed.sliceKeys) {
    const expectedViews = committed.loadedWithViews ? committed.heldViews?.[key]?.views : undefined
    const expectedEmpty = committed.loadedWithViews
      ? committed.heldViews?.[key]?.emptyGroups
      : undefined
    const viewsMismatch = committed.loadedWithViews
      ? context.editorViewsOf?.(key) !== expectedViews ||
        context.emptyGroupsOf?.(key) !== expectedEmpty
      : context.editorViewsOf?.(key) !== undefined ||
        (context.emptyGroupsOf?.(key)?.length ?? 0) > 0
    if (
      viewsMismatch ||
      !refs.rank.has(key) ||
      refs.subsumedByKey.has(key) ||
      workspaceMembership(session, key) !== refs.membership.get(key)
    ) {
      return null
    }
    const stored = storedShareRefs(session, key)
    if (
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
    if (
      !rawWs ||
      rawWs.groups.some((group) => group.tabOrder.length === 0) ||
      (rawWs.editorViews && rawWs.tabs.some((tab) => tab.kind === 'check-details'))
    ) {
      return null
    }
    const orderedTabs = tabsInOrder(rawWs)
    if (orderedTabs.length !== rawWs.tabs.length) {
      return null
    }
    // Read stored records directly from `session` so untouched unnormalized fields stay faithful to the store.
    const unifiedEntries = session.unifiedTabs?.[key] ?? []
    if (unifiedEntries.length !== orderedTabs.length) {
      return null
    }
    if (duplicateEditorTabAliases(unifiedEntries).size > 0) {
      return null
    }
    const rows = session.tabsByWorktree?.[key] ?? []
    const rowById = new Map<string, (typeof rows)[number]>()
    for (const row of rows) {
      if (rowById.has(row.id)) {
        return null
      }
      rowById.set(row.id, row)
    }
    const tabs: LayoutTab[] = []
    const panes = new Map<string, DesktopLayoutView['panes'][string]>()
    const terminalRows = new Map<string, LayoutContentFacts['terminalRows'][string]>()
    const scrollback = new Map<string, LayoutContentFacts['scrollback'][string]>()
    let tabLabels: LayoutContentFacts['tabLabels'][string] | undefined
    let lastFocusedAt: DesktopLayoutView['lastFocusedAt'][string] | undefined
    const nextLeaves: Record<string, LayoutLeaf> = {}
    const tabIds = new Set<string>()

    for (const entry of unifiedEntries) {
      if (tabIds.has(entry.id)) {
        return null
      }
      tabIds.add(entry.id)
      if (entry.lastFocusedAt !== undefined) {
        ;(lastFocusedAt ??= {})[entry.id] = entry.lastFocusedAt
      }
      if (entry.contentType === 'terminal') {
        const row = rowById.get(entry.entityId)
        const layout = session.terminalLayoutsByTabId?.[entry.entityId]
        if (!row || !layout) {
          return null
        }
        // Single-pane tabs with a leaf title may be stripped by sanitizeTerminalLayoutPaneTitles.
        if (
          layout.root?.type === 'leaf' &&
          layout.titlesByLeafId?.[layout.root.leafId] !== undefined
        ) {
          return null
        }
        const loadedTab = loadTerminalTab(row, entry)
        tabs.push({
          ...loadedTab,
          panes: { root: layout.root, ...pickStoredFields(layout, ['chatLeafId']) }
        })
        panes.set(row.id, {
          activeLeafId: layout.activeLeafId,
          expandedLeafId: layout.expandedLeafId
        })
        terminalRows.set(row.id, readStoredTerminalRowFacts(row, entry))
        for (const leafId of collectLayoutLeafIdsInOrder(layout.root)) {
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
          const leaf: LayoutLeaf = {
            ...pickStoredFields(rawLeaf ?? {}, [
              'ptyId',
              'incarnationId',
              'title',
              'lastGrid',
              'sleeping',
              'resume'
            ]),
            ...(generation !== undefined ? { ptyGeneration: generation } : {})
          }
          if (Object.keys(leaf).length > 0) {
            nextLeaves[leafId] = leaf
          }
          const sb = readStoredPaneScrollback(layout, leafId)
          if (sb) {
            scrollback.set(leafId, sb)
          }
        }
      } else {
        tabs.push(loadContentTab({ ...entry, contentType: entry.contentType }))
        ;(tabLabels ??= {})[entry.id] = entry.label
      }
    }
    if (terminalRows.size !== rows.length) {
      return null
    }
    const storedBrowserTabs = session.browserTabsByWorktree?.[key] ?? []
    if (storedBrowserTabs.length > 0) {
      const browserEntityIds = new Set(
        tabs.flatMap((tab) => (tab.kind === 'browser' ? [tab.entityId] : []))
      )
      if (storedBrowserTabs.some((bt) => !browserEntityIds.has(bt.id))) {
        return null
      }
    }

    let groups: DesktopLayoutView['groups'][string] | undefined
    const storedGroups = session.tabGroups?.[key] ?? []
    if (storedGroups.length > 0) {
      groups = {}
      readStoredGroupViews(storedGroups, new Map(), groups)
    }
    let editorDrafts: DesktopLayoutView['editorDrafts'][string] | undefined
    for (const file of session.openFilesByWorktree?.[key] ?? []) {
      const draft = readStoredEditorDraft(file)
      if (draft) {
        ;(editorDrafts ??= {})[editorFileKey(file)] = draft
      }
    }
    let browserTabs: LayoutContentFacts['browserTabs'][string] | undefined
    for (const bt of storedBrowserTabs) {
      ;(browserTabs ??= {})[bt.id] = readStoredBrowserTabState(bt)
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
      ...(rawWs.editorViews ? { editorViews: rawWs.editorViews } : {}),
      ...(Object.keys(nextLeaves).length > 0 ? { leaves: nextLeaves } : {}),
      ...(rawWs.closedTerminalTabs && Object.keys(rawWs.closedTerminalTabs).length > 0
        ? { closedTerminalTabs: rawWs.closedTerminalTabs }
        : {})
    }
    const all = new Set([...storedByKey.get(key)!, ...loadedShareRefs(workspace)])
    if (hasExternalSharer(refs, all, sliceKeySet)) {
      return null
    }
    nextRefs.set(key, all)
    workspaces.set(key, workspace)
    slices.set(key, {
      workspace,
      ...(groups ? { groups } : {}),
      ...(lastFocusedAt ? { lastFocusedAt } : {}),
      ...(editorDrafts ? { editorDrafts } : {}),
      ...(tabLabels ? { tabLabels } : {}),
      ...(browserTabs ? { browserTabs } : {}),
      panes,
      terminalRows,
      scrollback
    })
  }

  return { keys, workspaces, slices, nextRefs }
}
