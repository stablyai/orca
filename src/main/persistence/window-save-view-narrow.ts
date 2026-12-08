// Narrows a whole-partition WindowViewRecord (e.g. shutdown checkpoint / session:set) down to only
// the workspaces whose view or content facts differ from main's loaded partition, reusing the
// Loader's output instead of re-deriving stored views.

import { structuralValuesEqual } from '../../shared/collections/structural-value-equality'
import {
  presentViewRecordMaps,
  type WindowViewRecord
} from '../../shared/workspace-layout/persistence/window-view-record'
import type { WorkspaceLayoutModel } from '../../shared/workspace-layout/workspace-layout-model'
import { workspaceMembership } from '../../shared/workspace-layout/persistence/workspace-layout-load-slice'
import type { LoadedWorkspaceLayoutRead } from '../../shared/workspace-layout/persistence/workspace-layout-load-types'
import { MAX_SLICED_WORKSPACES } from '../../shared/workspace-layout/persistence/workspace-layout-session-refs-cache'
import { collectLayoutLeafIdsInOrder } from '../../shared/workspace-layout/terminal-topology/terminal-pane-tree'
import type { WorkspaceLayout } from '../../shared/workspace-layout/workspace-layout-model'
import type {
  WorkspaceSessionPatch,
  WorkspaceSessionState
} from '../../shared/workspace-session/workspace-session-state-types'

const ownEntry = <T>(record: Record<string, T> | undefined, key: string): T | undefined =>
  record && Object.hasOwn(record, key) ? record[key] : undefined

const isEmptyRecord = (v: unknown): boolean =>
  typeof v === 'object' && v !== null && Object.keys(v).length === 0

function sameOptionalRecord(sent: unknown, current: unknown): boolean {
  if (sent === undefined) {
    return current === undefined || isEmptyRecord(current)
  }
  if (current === undefined) {
    return isEmptyRecord(sent)
  }
  return sent === current || structuralValuesEqual(sent, current)
}

function sameOptionalValue(sent: unknown, current: unknown): boolean {
  if (sent === current) {
    return true
  }
  if (sent === undefined || current === undefined) {
    return false
  }
  return structuralValuesEqual(sent, current)
}

function mapEntryDiffers<T>(
  sentMap: Record<string, T> | undefined,
  currentMap: Record<string, T>,
  key: string,
  isCovered: boolean,
  same: (sent: unknown, current: unknown) => boolean
): boolean {
  if (!sentMap || (!isCovered && !Object.hasOwn(sentMap, key))) {
    return false
  }
  return !same(ownEntry(sentMap, key), ownEntry(currentMap, key))
}

function pickRecordKeys<T>(
  source: Record<string, T> | undefined,
  keys: Iterable<string>
): Record<string, T> | undefined {
  if (!source) {
    return undefined
  }
  const entries: [string, T][] = []
  for (const key of keys) {
    if (Object.hasOwn(source, key)) {
      entries.push([key, source[key]!])
    }
  }
  return Object.fromEntries(entries)
}

function workspaceDiffers(
  key: string,
  workspace: WorkspaceLayout,
  loaded: LoadedWorkspaceLayoutRead,
  storedRowOwners: WorkspaceSessionState['tabsByWorktree'],
  visited: Readonly<Record<string, number>> | undefined,
  record: WindowViewRecord,
  isCovered: boolean
): boolean {
  if (
    visited &&
    Object.hasOwn(visited, key) &&
    !(storedRowOwners && Object.hasOwn(storedRowOwners, key))
  ) {
    return true
  }
  if (
    mapEntryDiffers(record.groups, loaded.desktopView.groups, key, isCovered, sameOptionalRecord) ||
    mapEntryDiffers(
      record.lastFocusedAt,
      loaded.desktopView.lastFocusedAt,
      key,
      isCovered,
      sameOptionalRecord
    ) ||
    mapEntryDiffers(
      record.editorDrafts,
      loaded.desktopView.editorDrafts,
      key,
      isCovered,
      sameOptionalRecord
    ) ||
    mapEntryDiffers(record.tabLabels, loaded.facts.tabLabels, key, isCovered, sameOptionalRecord) ||
    mapEntryDiffers(
      record.browserTabs,
      loaded.facts.browserTabs,
      key,
      isCovered,
      sameOptionalRecord
    )
  ) {
    return true
  }
  if (!record.panes && !record.terminalRows && !record.scrollback) {
    return false
  }
  for (const tab of workspace.tabs) {
    if (tab.kind !== 'terminal') {
      continue
    }
    const rowId = tab.entityId
    if (
      mapEntryDiffers(
        record.panes,
        loaded.desktopView.panes,
        rowId,
        isCovered,
        sameOptionalValue
      ) ||
      mapEntryDiffers(
        record.terminalRows,
        loaded.facts.terminalRows,
        rowId,
        isCovered,
        sameOptionalValue
      )
    ) {
      return true
    }
    if (record.scrollback) {
      for (const leafId of collectLayoutLeafIdsInOrder(tab.panes.root)) {
        if (
          mapEntryDiffers(
            record.scrollback,
            loaded.facts.scrollback,
            leafId,
            isCovered,
            sameOptionalValue
          )
        ) {
          return true
        }
      }
    }
  }
  return false
}

/**
 * Narrow a large `WindowViewRecord` against the Loader's output for `stored` so `windowViewSaveForMain`
 * loads and saves only the workspaces whose view or content facts actually changed.
 */
export function narrowWindowViewRecordFromLoaded(
  loaded: LoadedWorkspaceLayoutRead,
  stored: WorkspaceSessionState,
  own: WorkspaceSessionPatch,
  record: WindowViewRecord
): WindowViewRecord {
  if (
    record.workspaces.length <= MAX_SLICED_WORKSPACES ||
    Object.keys(stored.terminalSurfaceTombstonesByPaneKey ?? {}).length > 0
  ) {
    return record
  }
  const covered = new Set(record.workspaces)
  const visited = Object.hasOwn(own, 'lastVisitedAtByWorktreeId')
    ? own.lastVisitedAtByWorktreeId
    : stored.lastVisitedAtByWorktreeId
  const storedRowOwners = stored.tabsByWorktree
  const changedWorkspaces: string[] = []
  for (const [key, workspace] of Object.entries(loaded.layout.workspaces)) {
    if (
      !workspaceDiffers(key, workspace, loaded, storedRowOwners, visited, record, covered.has(key))
    ) {
      continue
    }
    if (!covered.has(key)) {
      return record
    }
    changedWorkspaces.push(key)
    if (changedWorkspaces.length > MAX_SLICED_WORKSPACES) {
      return record
    }
  }
  if (changedWorkspaces.length === 0) {
    return { workspaces: [] }
  }
  const rowIds = new Set<string>()
  const leafIds = new Set<string>()
  for (const key of changedWorkspaces) {
    const workspace = loaded.layout.workspaces[key]
    if (!workspace) {
      continue
    }
    for (const tab of workspace.tabs) {
      if (tab.kind !== 'terminal') {
        continue
      }
      rowIds.add(tab.entityId)
      if (record.scrollback) {
        for (const leafId of collectLayoutLeafIdsInOrder(tab.panes.root)) {
          leafIds.add(leafId)
        }
      }
    }
  }
  return {
    workspaces: changedWorkspaces,
    ...(record.groups ? { groups: pickRecordKeys(record.groups, changedWorkspaces) } : {}),
    ...(record.lastFocusedAt
      ? { lastFocusedAt: pickRecordKeys(record.lastFocusedAt, changedWorkspaces) }
      : {}),
    ...(record.editorDrafts
      ? { editorDrafts: pickRecordKeys(record.editorDrafts, changedWorkspaces) }
      : {}),
    ...(record.tabLabels ? { tabLabels: pickRecordKeys(record.tabLabels, changedWorkspaces) } : {}),
    ...(record.browserTabs
      ? { browserTabs: pickRecordKeys(record.browserTabs, changedWorkspaces) }
      : {}),
    ...(record.panes ? { panes: pickRecordKeys(record.panes, rowIds) } : {}),
    ...(record.terminalRows ? { terminalRows: pickRecordKeys(record.terminalRows, rowIds) } : {}),
    ...(record.scrollback ? { scrollback: pickRecordKeys(record.scrollback, leafIds) } : {})
  }
}

/** True when `record` carries at least one entry in any of its view or fact maps. */
export function hasAnyViewMapEntries(record: WindowViewRecord): boolean {
  for (const map of presentViewRecordMaps(record)) {
    if (Object.keys(record[map] ?? {}).length > 0) {
      return true
    }
  }
  return false
}

export function hasAnyNewVisitedOwner(
  stored: WorkspaceSessionState,
  visited: Readonly<Record<string, number>> | undefined
): boolean {
  if (!visited) {
    return false
  }
  const storedRowOwners = stored.tabsByWorktree
  for (const key of Object.keys(visited)) {
    if (!(storedRowOwners && Object.hasOwn(storedRowOwners, key))) {
      return true
    }
  }
  return false
}

/** Visited empty workspaces retain owner rows so recorded closes survive relaunch. */
export function withVisitedRowOwners(
  layout: WorkspaceLayoutModel,
  visited: Readonly<Record<string, number>> | undefined
): WorkspaceLayoutModel {
  if (!visited) {
    return layout
  }
  const added = Object.keys(layout.workspaces).filter(
    (key) => Object.hasOwn(visited, key) && !layout.legacy.terminalRowOwners[key]
  )
  if (added.length === 0) {
    return layout
  }
  const owners = { ...layout.legacy.terminalRowOwners }
  for (const key of added) {
    owners[key] = true
  }
  return { ...layout, legacy: { ...layout.legacy, terminalRowOwners: owners } }
}

/** Workspaces in `stored` that `visited` would add to `terminalRowOwners` (absent from `tabsByWorktree`). */
export function missingVisitedRowOwners(
  stored: WorkspaceSessionState,
  visited: Readonly<Record<string, number>> | undefined
): string[] {
  if (!visited) {
    return []
  }
  const missing: string[] = []
  for (const key of Object.keys(visited)) {
    if (
      !Object.hasOwn(stored.tabsByWorktree ?? {}, key) &&
      workspaceMembership(stored, key) !== 0
    ) {
      missing.push(key)
    }
  }
  return missing
}
