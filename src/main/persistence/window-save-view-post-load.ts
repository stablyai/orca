// Post-load narrowing for whole-partition WindowViewRecord merges: after one full load, diff against `loaded`
// so unchanged or lightly changed partitions skip 2x full saveWorkspaceLayout, full patchStoredSession, and a 2nd reload.

import { structuralValuesEqual } from '../../shared/collections/structural-value-equality'
import { collectLayoutLeafIdsInOrder } from '../../shared/workspace-layout/terminal-topology/terminal-pane-tree'
import { MAX_ADAPTIVE_SLICED_WORKSPACES } from '../../shared/workspace-layout/persistence/workspace-layout-load-ties'
import type { LoadedWorkspaceLayout } from '../../shared/workspace-layout/persistence/workspace-layout-load-types'
import {
  picked,
  type WindowViewRecord,
  type WindowViewRecordMapName
} from '../../shared/workspace-layout/persistence/window-view-record'
import type { WorkspaceLayout } from '../../shared/workspace-layout/workspace-layout-model'

const WORKSPACE_MAPS = [
  'groups',
  'lastFocusedAt',
  'editorDrafts',
  'tabLabels',
  'browserTabs'
] as const

const ownEntry = <T>(record: Record<string, T> | undefined, key: string): T | undefined =>
  record && Object.hasOwn(record, key) ? record[key] : undefined

const loadedWorkspaceMap = (
  loaded: LoadedWorkspaceLayout,
  map: (typeof WORKSPACE_MAPS)[number]
): Record<string, unknown> =>
  map === 'tabLabels' || map === 'browserTabs' ? loaded.facts[map] : loaded.desktopView[map]

function hasInvalidPaneSelection(ws: WorkspaceLayout, loaded: LoadedWorkspaceLayout): boolean {
  for (const tab of ws.tabs) {
    if (tab.kind !== 'terminal') {
      continue
    }
    const sel = loaded.desktopView.panes[tab.entityId]
    if (!sel) {
      continue
    }
    const leaves = collectLayoutLeafIdsInOrder(tab.panes.root)
    if (
      (sel.activeLeafId !== null && !leaves.includes(sel.activeLeafId)) ||
      (sel.expandedLeafId !== null && !leaves.includes(sel.expandedLeafId))
    ) {
      return true
    }
  }
  return false
}

function needsRoundTripNormalization(
  wsKey: string,
  ws: WorkspaceLayout,
  loaded: LoadedWorkspaceLayout,
  presentSet: ReadonlySet<WindowViewRecordMapName>
): boolean {
  const groups = presentSet.has('groups') ? loaded.desktopView.groups[wsKey] : undefined
  const focused = presentSet.has('lastFocusedAt')
    ? loaded.desktopView.lastFocusedAt[wsKey]
    : undefined
  const labels = presentSet.has('tabLabels') ? loaded.facts.tabLabels[wsKey] : undefined
  if (groups || focused || labels) {
    const placedTabs = new Set<string>()
    const nonemptyGroups = new Map<string, ReadonlySet<string>>()
    for (const group of ws.groups) {
      if (group.tabOrder.length === 0) {
        if (groups && Object.hasOwn(groups, group.id)) {
          return true
        }
        continue
      }
      nonemptyGroups.set(group.id, new Set(group.tabOrder))
      group.tabOrder.forEach((tabId) => placedTabs.add(tabId))
    }
    if (
      groups &&
      Object.entries(groups).some(([groupId, sel]) => {
        const order = nonemptyGroups.get(groupId)
        return (
          !order ||
          (sel.activeTabId !== null && !order.has(sel.activeTabId)) ||
          sel.recentTabIds?.some((tabId) => !order.has(tabId))
        )
      })
    ) {
      return true
    }
    if (
      (focused && Object.keys(focused).some((tabId) => !placedTabs.has(tabId))) ||
      (labels && Object.keys(labels).some((tabId) => !placedTabs.has(tabId)))
    ) {
      return true
    }
  }
  return presentSet.has('panes') && hasInvalidPaneSelection(ws, loaded)
}

function workspaceDiffersFromLoaded(
  wsKey: string,
  ws: WorkspaceLayout,
  loaded: LoadedWorkspaceLayout,
  record: WindowViewRecord
): boolean {
  for (const map of WORKSPACE_MAPS) {
    const sent: Record<string, unknown> | undefined = record[map]
    if (
      sent &&
      !structuralValuesEqual(loadedWorkspaceMap(loaded, map)[wsKey], ownEntry(sent, wsKey))
    ) {
      return true
    }
  }
  if (!record.panes && !record.terminalRows && !record.scrollback) {
    return false
  }
  for (const tab of ws.tabs) {
    if (tab.kind !== 'terminal') {
      continue
    }
    if (
      (record.panes &&
        !structuralValuesEqual(
          loaded.desktopView.panes[tab.entityId],
          ownEntry(record.panes, tab.entityId)
        )) ||
      (record.terminalRows &&
        !structuralValuesEqual(
          loaded.facts.terminalRows[tab.entityId],
          ownEntry(record.terminalRows, tab.entityId)
        ))
    ) {
      return true
    }
    if (
      record.scrollback &&
      collectLayoutLeafIdsInOrder(tab.panes.root).some(
        (leafId) =>
          !structuralValuesEqual(
            loaded.facts.scrollback[leafId],
            ownEntry(record.scrollback, leafId)
          )
      )
    ) {
      return true
    }
  }
  return false
}

function buildNarrowSubRecord(
  loaded: LoadedWorkspaceLayout,
  record: WindowViewRecord,
  changedWorkspaces: readonly string[]
): WindowViewRecord {
  const rowIds: string[] = []
  const leafIds: string[] = []
  const needRows = record.panes !== undefined || record.terminalRows !== undefined
  const needLeaves = record.scrollback !== undefined
  if (needRows || needLeaves) {
    for (const wsKey of changedWorkspaces) {
      for (const tab of loaded.layout.workspaces[wsKey]?.tabs ?? []) {
        if (tab.kind !== 'terminal') {
          continue
        }
        if (needRows) {
          rowIds.push(tab.entityId)
        }
        if (needLeaves) {
          leafIds.push(...collectLayoutLeafIdsInOrder(tab.panes.root))
        }
      }
    }
  }
  const out: WindowViewRecord = { workspaces: [...changedWorkspaces] }
  for (const map of WORKSPACE_MAPS) {
    if (record[map] !== undefined) {
      Object.assign(out, { [map]: picked<unknown>(record[map], changedWorkspaces) })
    }
  }
  if (record.panes !== undefined) {
    out.panes = picked(record.panes, rowIds)
  }
  if (record.scrollback !== undefined) {
    out.scrollback = picked(record.scrollback, leafIds)
  }
  if (record.terminalRows !== undefined) {
    out.terminalRows = picked(record.terminalRows, rowIds)
  }
  return out
}

function hasForeignTargetKey(
  record: WindowViewRecord,
  loaded: LoadedWorkspaceLayout,
  recordWsSet: ReadonlySet<string>,
  tabToWorkspace: ReadonlyMap<string, string> | null,
  leafToWorkspace: ReadonlyMap<string, string> | null
): boolean {
  for (const map of WORKSPACE_MAPS) {
    const sent = record[map]
    if (
      sent &&
      Object.keys(sent).some(
        (key) => !recordWsSet.has(key) && Object.hasOwn(loaded.layout.workspaces, key)
      )
    ) {
      return true
    }
  }
  const hitsForeign = (
    sent: Record<string, unknown> | undefined,
    index: ReadonlyMap<string, string> | null
  ) =>
    sent !== undefined &&
    index !== null &&
    Object.keys(sent).some((id) => {
      const home = index.get(id)
      return home !== undefined && !recordWsSet.has(home)
    })
  return (
    hitsForeign(record.panes, tabToWorkspace) ||
    hitsForeign(record.terminalRows, tabToWorkspace) ||
    hitsForeign(record.scrollback, leafToWorkspace)
  )
}

export type NarrowedLoadedViewRecord = {
  changedWorkspaces: string[]
  unchangedWorkspaces: string[]
  subRecord: WindowViewRecord
}

/**
 * Diff an unsliced `record` against an already-loaded partition `loaded`.
 * Returns `null` if >MAX_ADAPTIVE_SLICED_WORKSPACES differ or if any map targets a loaded workspace outside `record.workspaces`.
 */
export function narrowLoadedViewRecord(
  loaded: LoadedWorkspaceLayout,
  record: WindowViewRecord,
  visited: Readonly<Record<string, number>> | undefined,
  presentMaps: readonly WindowViewRecordMapName[]
): NarrowedLoadedViewRecord | null {
  const recordWsSet = new Set(record.workspaces)
  const tabToWorkspace =
    record.panes !== undefined || record.terminalRows !== undefined
      ? new Map<string, string>()
      : null
  const leafToWorkspace = record.scrollback !== undefined ? new Map<string, string>() : null
  const changedSet = new Set<string>()

  for (const [wsKey, ws] of Object.entries(loaded.layout.workspaces)) {
    if (
      visited &&
      Object.hasOwn(visited, wsKey) &&
      !loaded.layout.legacy.terminalRowOwners[wsKey]
    ) {
      if (!recordWsSet.has(wsKey) || changedSet.size >= MAX_ADAPTIVE_SLICED_WORKSPACES) {
        return null
      }
      changedSet.add(wsKey)
    }
    if (!tabToWorkspace && !leafToWorkspace) {
      continue
    }
    for (const tab of ws.tabs) {
      if (tab.kind !== 'terminal') {
        continue
      }
      tabToWorkspace?.set(tab.entityId, wsKey)
      if (leafToWorkspace) {
        collectLayoutLeafIdsInOrder(tab.panes.root).forEach((id) => leafToWorkspace.set(id, wsKey))
      }
    }
  }
  if (hasForeignTargetKey(record, loaded, recordWsSet, tabToWorkspace, leafToWorkspace)) {
    return null
  }
  const presentSet = new Set(presentMaps)
  for (const wsKey of recordWsSet) {
    const ws = !changedSet.has(wsKey) ? loaded.layout.workspaces[wsKey] : undefined
    if (
      ws &&
      (workspaceDiffersFromLoaded(wsKey, ws, loaded, record) ||
        (presentSet.size > 0 && needsRoundTripNormalization(wsKey, ws, loaded, presentSet)))
    ) {
      if (changedSet.size >= MAX_ADAPTIVE_SLICED_WORKSPACES) {
        return null
      }
      changedSet.add(wsKey)
    }
  }
  const changedWorkspaces = [...changedSet]
  const unchangedWorkspaces = [...recordWsSet].filter((wsKey) => !changedSet.has(wsKey))
  return {
    changedWorkspaces,
    unchangedWorkspaces,
    subRecord: buildNarrowSubRecord(loaded, record, changedWorkspaces)
  }
}

/** Combine `base` (unchanged workspaces read from `loaded`) with `overlay` (re-read changed workspaces). */
export function mergeKeptViewRecords(
  workspaces: readonly string[],
  base: WindowViewRecord,
  overlay: WindowViewRecord,
  maps: readonly WindowViewRecordMapName[]
): WindowViewRecord {
  const entries = maps.map((map): [WindowViewRecordMapName, unknown] => [
    map,
    { ...base[map], ...overlay[map] }
  ])
  return { workspaces: [...workspaces], ...Object.fromEntries(entries) }
}
