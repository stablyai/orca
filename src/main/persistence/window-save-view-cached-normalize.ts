// Normalize incoming WindowViewRecord entries against an already-loaded workspace layout.

import { editorFileKey } from '../../shared/workspace-layout/editor-tabs/workspace-layout-editor-tab-file'
import type {
  WindowViewRecord,
  WindowViewRecordMapName
} from '../../shared/workspace-layout/persistence/window-view-record'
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

export const ownViewEntry = <T>(
  record: Record<string, T> | undefined,
  key: string
): T | undefined => (record && Object.hasOwn(record, key) ? record[key] : undefined)

const VIEW_MAP_FIELDS: Record<WindowViewRecordMapName, readonly ViewSaveField[]> = {
  groups: ['tabGroups'],
  lastFocusedAt: ['unifiedTabs'],
  tabLabels: ['unifiedTabs'],
  editorDrafts: ['openFilesByWorktree'],
  browserTabs: ['browserTabsByWorktree'],
  terminalRows: ['tabsByWorktree', 'unifiedTabs'],
  panes: ['terminalLayoutsByTabId', 'tabsByWorktree'],
  scrollback: ['terminalLayoutsByTabId']
}

export function fieldsForViewSave(
  maps: readonly WindowViewRecordMapName[],
  hasAddedVisitedOwners: boolean
): Set<ViewSaveField> {
  const fields = new Set<ViewSaveField>(hasAddedVisitedOwners ? ['tabsByWorktree'] : undefined)
  for (const map of maps) {
    for (const field of VIEW_MAP_FIELDS[map]) {
      fields.add(field)
    }
  }
  return fields
}

export function collectAffectedWorkspaces(
  workspaces: Readonly<Record<string, WorkspaceLayout>>,
  record: WindowViewRecord,
  addedVisitedOwners: readonly string[]
): { affectedKeys: string[]; recordKeySet: Set<string> } {
  const affected = new Set<string>()
  const recordKeySet = new Set<string>()
  for (const key of record.workspaces) {
    recordKeySet.add(key)
    if (Object.hasOwn(workspaces, key)) {
      affected.add(key)
    }
  }
  for (const key of addedVisitedOwners) {
    if (Object.hasOwn(workspaces, key)) {
      affected.add(key)
    }
  }
  if (record.panes || record.terminalRows || record.scrollback) {
    for (const [key, workspace] of Object.entries(workspaces)) {
      if (affected.has(key)) {
        continue
      }
      let hits = false
      for (const tab of workspace.tabs) {
        if (tab.kind !== 'terminal') {
          continue
        }
        if (
          (record.panes && Object.hasOwn(record.panes, tab.entityId)) ||
          (record.terminalRows && Object.hasOwn(record.terminalRows, tab.entityId))
        ) {
          hits = true
          break
        }
        if (record.scrollback) {
          for (const leafId of collectLayoutLeafIdsInOrder(tab.panes.root)) {
            if (Object.hasOwn(record.scrollback, leafId)) {
              hits = true
              break
            }
          }
          if (hits) {
            break
          }
        }
      }
      if (hits) {
        affected.add(key)
      }
    }
  }
  return { affectedKeys: [...affected], recordKeySet }
}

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
        changedKeys.add(key)
      }
      setSafeProp(panes, rowId, next)
    }
    if (record.terminalRows && (inRecord || Object.hasOwn(record.terminalRows, rowId))) {
      const sent = ownViewEntry(record.terminalRows, rowId)
      const next = {
        title: sent?.title ?? tab.customTitle ?? tab.terminal.defaultTitle ?? '',
        ...(sent?.generation !== undefined ? { generation: sent.generation } : {})
      }
      if (!structuralValuesEqual(ownViewEntry(cachedTerminalRows, rowId), next)) {
        changedKeys.add(key)
      }
      setSafeProp(terminalRows, rowId, next)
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
          changedKeys.add(key)
        }
        if (next === undefined) {
          delete scrollback[leafId]
        } else {
          setSafeProp(scrollback, leafId, next)
        }
      }
    }
  }
}
