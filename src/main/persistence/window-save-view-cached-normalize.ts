// Normalize incoming WindowViewRecord entries against an already-loaded workspace layout.

import { editorFileKey } from '../../shared/workspace-layout/editor-tabs/workspace-layout-editor-tab-file'
import type { WindowViewRecord } from '../../shared/workspace-layout/persistence/window-view-record'
import {
  markChangedFieldsForMap,
  ownViewEntry,
  setOrDeleteViewEntry
} from './window-save-view-cached-fields'
import {
  BLANK_BROWSER_TAB_STATE,
  BROWSER_TAB_LAYOUT_FIELDS,
  BROWSER_TAB_WORKSPACE_FIELDS,
  EDITOR_DRAFT_FIELDS,
  type BrowserTabLiveState,
  type DesktopLayoutView,
  type EditorDraft,
  type LayoutContentFacts
} from '../../shared/workspace-layout/persistence/workspace-layout-beside'
import type { ViewSaveField } from '../../shared/workspace-layout/persistence/workspace-layout-save-view-fields'
import {
  omitStoredFields,
  pickStoredFields,
  setSafeProp
} from '../../shared/workspace-layout/persistence/stored-record-fields'
import { structuralValuesEqual } from '../../shared/collections/structural-value-equality'
import type { LoadedWorkspaceLayoutRead } from '../../shared/workspace-layout/persistence/workspace-layout-load-types'
import { collectLayoutLeafIdsInOrder } from '../../shared/workspace-layout/terminal-topology/terminal-pane-tree'
import type { WorkspaceLayout } from '../../shared/workspace-layout/workspace-layout-model'

const BROWSER_OMIT_FIELDS = [...BROWSER_TAB_LAYOUT_FIELDS, ...BROWSER_TAB_WORKSPACE_FIELDS] as const

export function normalizeGroupsForWorkspace(
  workspace: WorkspaceLayout,
  sent: DesktopLayoutView['groups'][string] | undefined
): DesktopLayoutView['groups'][string] | undefined {
  const persistedGroups = workspace.groups.filter((group) => group.tabOrder.length > 0)
  if (persistedGroups.length === 0) {
    return undefined
  }
  const out: DesktopLayoutView['groups'][string] = {}
  for (const group of persistedGroups) {
    const selection = ownViewEntry(sent, group.id)
    const activeTabId = selection?.activeTabId
    out[group.id] = {
      activeTabId: activeTabId && group.tabOrder.includes(activeTabId) ? activeTabId : null,
      ...(selection?.recentTabIds
        ? { recentTabIds: selection.recentTabIds.filter((id) => group.tabOrder.includes(id)) }
        : {})
    }
  }
  return out
}

export function normalizeLastFocusedForWorkspace(
  workspace: WorkspaceLayout,
  sent: DesktopLayoutView['lastFocusedAt'][string] | undefined
): DesktopLayoutView['lastFocusedAt'][string] | undefined {
  const persistedGroups = workspace.groups.filter((group) => group.tabOrder.length > 0)
  if (persistedGroups.length === 0 || !sent) {
    return undefined
  }
  const out: Record<string, number> = {}
  let count = 0
  for (const group of persistedGroups) {
    for (const tabId of group.tabOrder) {
      const value = ownViewEntry(sent, tabId)
      if (value !== undefined) {
        out[tabId] = value
        count += 1
      }
    }
  }
  return count > 0 ? out : undefined
}

export function normalizeEditorDraftsForWorkspace(
  workspace: WorkspaceLayout,
  sent: DesktopLayoutView['editorDrafts'][string] | undefined
): DesktopLayoutView['editorDrafts'][string] | undefined {
  if (!workspace.editorFiles || !sent) {
    return undefined
  }
  const out: Record<string, EditorDraft> = {}
  let count = 0
  for (const file of workspace.editorFiles) {
    const fileKey = editorFileKey(file)
    const raw = ownViewEntry(sent, fileKey)
    if (!raw) {
      continue
    }
    const picked = pickStoredFields(raw, EDITOR_DRAFT_FIELDS)
    if (Object.keys(picked).length > 0) {
      out[fileKey] = picked
      count += 1
    }
  }
  return count > 0 ? out : undefined
}

export function normalizeTabLabelsForWorkspace(
  workspace: WorkspaceLayout,
  sent: LayoutContentFacts['tabLabels'][string] | undefined
): LayoutContentFacts['tabLabels'][string] | undefined {
  const persistedGroups = workspace.groups.filter((group) => group.tabOrder.length > 0)
  if (persistedGroups.length === 0) {
    return undefined
  }
  const placed = new Set<string>()
  for (const group of persistedGroups) {
    for (const tabId of group.tabOrder) {
      placed.add(tabId)
    }
  }
  const out: Record<string, string> = {}
  let count = 0
  for (const tab of workspace.tabs) {
    if (tab.kind === 'terminal' || !placed.has(tab.id)) {
      continue
    }
    out[tab.id] = ownViewEntry(sent, tab.id) ?? ''
    count += 1
  }
  return count > 0 ? out : undefined
}

export function normalizeBrowserTabsForWorkspace(
  workspace: WorkspaceLayout,
  sent: LayoutContentFacts['browserTabs'][string] | undefined
): LayoutContentFacts['browserTabs'][string] | undefined {
  if (!workspace.browserTabs || workspace.browserTabs.length === 0) {
    return undefined
  }
  const out: Record<string, BrowserTabLiveState> = {}
  for (const tab of workspace.browserTabs) {
    const raw = ownViewEntry(sent, tab.id)
    const merged: Record<string, unknown> = raw ? { ...raw } : { ...BLANK_BROWSER_TAB_STATE }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: BLANK_BROWSER_TAB_STATE supplies every required BrowserTabLiveState field.
    out[tab.id] = omitStoredFields(merged, BROWSER_OMIT_FIELDS) as BrowserTabLiveState
  }
  return out
}

export function applyWorkspaceViewMaps(
  key: string,
  workspace: WorkspaceLayout,
  record: WindowViewRecord,
  cachedRead: LoadedWorkspaceLayoutRead,
  targets: {
    groups: DesktopLayoutView['groups']
    lastFocusedAt: DesktopLayoutView['lastFocusedAt']
    editorDrafts: DesktopLayoutView['editorDrafts']
    tabLabels: LayoutContentFacts['tabLabels']
    browserTabs: LayoutContentFacts['browserTabs']
  },
  changedKeys: Set<string>,
  changedKeysByField: Map<ViewSaveField, Set<string>>
): void {
  const apply = <T>(
    map: 'groups' | 'lastFocusedAt' | 'editorDrafts' | 'tabLabels' | 'browserTabs',
    cached: Record<string, T>,
    target: Record<string, T>,
    next: T | undefined
  ): void => {
    if (!structuralValuesEqual(ownViewEntry(cached, key), next)) {
      markChangedFieldsForMap(changedKeys, changedKeysByField, map, key)
      setOrDeleteViewEntry(target, key, next)
    }
  }
  if (record.groups) {
    apply(
      'groups',
      cachedRead.desktopView.groups,
      targets.groups,
      normalizeGroupsForWorkspace(workspace, ownViewEntry(record.groups, key))
    )
  }
  if (record.lastFocusedAt) {
    apply(
      'lastFocusedAt',
      cachedRead.desktopView.lastFocusedAt,
      targets.lastFocusedAt,
      normalizeLastFocusedForWorkspace(workspace, ownViewEntry(record.lastFocusedAt, key))
    )
  }
  if (record.editorDrafts) {
    apply(
      'editorDrafts',
      cachedRead.desktopView.editorDrafts,
      targets.editorDrafts,
      normalizeEditorDraftsForWorkspace(workspace, ownViewEntry(record.editorDrafts, key))
    )
  }
  if (record.tabLabels) {
    apply(
      'tabLabels',
      cachedRead.facts.tabLabels,
      targets.tabLabels,
      normalizeTabLabelsForWorkspace(workspace, ownViewEntry(record.tabLabels, key))
    )
  }
  if (record.browserTabs) {
    apply(
      'browserTabs',
      cachedRead.facts.browserTabs,
      targets.browserTabs,
      normalizeBrowserTabsForWorkspace(workspace, ownViewEntry(record.browserTabs, key))
    )
  }
}

export function applyTerminalTabViewMaps(
  key: string,
  workspace: WorkspaceLayout,
  inRecord: boolean,
  record: WindowViewRecord,
  cachedRead: LoadedWorkspaceLayoutRead,
  panes: DesktopLayoutView['panes'],
  terminalRows: LayoutContentFacts['terminalRows'],
  scrollback: LayoutContentFacts['scrollback'],
  changedKeys: Set<string>,
  changedKeysByField: Map<ViewSaveField, Set<string>>,
  keptRowIds: string[],
  keptLeafIds: string[],
  needKeptRows: boolean,
  needKeptLeaves: boolean
): void {
  const cachedPanes = cachedRead.desktopView.panes
  const cachedTerminalRows = cachedRead.facts.terminalRows
  const cachedScrollback = cachedRead.facts.scrollback
  for (const tab of workspace.tabs) {
    if (tab.kind !== 'terminal') {
      continue
    }
    const rowId = tab.entityId
    const leafIds =
      record.panes || record.scrollback ? collectLayoutLeafIdsInOrder(tab.panes.root) : []
    if (needKeptRows && inRecord) {
      keptRowIds.push(rowId)
    }
    if (needKeptLeaves && inRecord) {
      keptLeafIds.push(...leafIds)
    }
    if (record.panes && (inRecord || Object.hasOwn(record.panes, rowId))) {
      const sent = ownViewEntry(record.panes, rowId)
      const next = {
        activeLeafId:
          sent?.activeLeafId !== undefined &&
          (sent.activeLeafId === null || leafIds.includes(sent.activeLeafId))
            ? sent.activeLeafId
            : (leafIds[0] ?? null),
        expandedLeafId:
          sent?.expandedLeafId && leafIds.includes(sent.expandedLeafId) ? sent.expandedLeafId : null
      }
      if (!structuralValuesEqual(ownViewEntry(cachedPanes, rowId), next)) {
        markChangedFieldsForMap(changedKeys, changedKeysByField, 'panes', key)
        setSafeProp(panes, rowId, next)
      }
    }
    if (record.terminalRows && (inRecord || Object.hasOwn(record.terminalRows, rowId))) {
      const sent = ownViewEntry(record.terminalRows, rowId)
      const next = {
        title: sent?.title ?? tab.customTitle ?? tab.terminal.defaultTitle ?? '',
        ...(sent?.generation !== undefined ? { generation: sent.generation } : {})
      }
      if (!structuralValuesEqual(ownViewEntry(cachedTerminalRows, rowId), next)) {
        markChangedFieldsForMap(changedKeys, changedKeysByField, 'terminalRows', key)
        setSafeProp(terminalRows, rowId, next)
      }
    }
    if (record.scrollback) {
      for (const leafId of leafIds) {
        if (!inRecord && !Object.hasOwn(record.scrollback, leafId)) {
          continue
        }
        const sent = ownViewEntry(record.scrollback, leafId)
        const next =
          sent && (sent.buffer !== undefined || sent.scrollbackRef !== undefined)
            ? {
                ...(sent.buffer !== undefined ? { buffer: sent.buffer } : {}),
                ...(sent.scrollbackRef !== undefined ? { scrollbackRef: sent.scrollbackRef } : {})
              }
            : undefined
        if (!structuralValuesEqual(ownViewEntry(cachedScrollback, leafId), next)) {
          markChangedFieldsForMap(changedKeys, changedKeysByField, 'scrollback', key)
          if (next === undefined) {
            delete scrollback[leafId]
          } else {
            setSafeProp(scrollback, leafId, next)
          }
        }
      }
    }
  }
}
