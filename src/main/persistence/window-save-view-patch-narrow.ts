// Narrows large WindowViewRecords for windowViewPatchForMain while preserving exact `unkept` entries
// against the cached Loader output (catching normalized/dropped entries and absent keys).

import { editorFileKey } from '../../shared/workspace-layout/editor-tabs/workspace-layout-editor-tab-file'
import {
  presentViewRecordMaps,
  unkeptViewRecordEntries,
  type WindowViewRecord,
  type WindowViewRecordMapName
} from '../../shared/workspace-layout/persistence/window-view-record'
import type { LoadedWorkspaceLayoutRead } from '../../shared/workspace-layout/persistence/workspace-layout-load-types'
import { MAX_SLICED_WORKSPACES } from '../../shared/workspace-layout/persistence/workspace-layout-session-refs-cache'
import { collectLayoutLeafIdsInOrder } from '../../shared/workspace-layout/terminal-topology/terminal-pane-tree'
import type { WorkspaceLayout } from '../../shared/workspace-layout/workspace-layout-model'
import type {
  WorkspaceSessionPatch,
  WorkspaceSessionState
} from '../../shared/workspace-session/workspace-session-state-types'
import { narrowWindowViewRecordFromLoaded } from './window-save-view-narrow'

export type NarrowedPatchWindowViewRecord = {
  record: WindowViewRecord
  /** True when narrowing succeeded (so `record` is a narrowed subset of the incoming record). */
  narrowed: boolean
  /** Maps known to carry entries that `saveWorkspaceLayout` drops or normalizes (for exact `unkept`). */
  unkeptMaps: ReadonlySet<WindowViewRecordMapName>
}

const VIEW_MAP_SOURCES: Record<WindowViewRecordMapName, readonly string[]> = {
  groups: ['tabGroups'],
  lastFocusedAt: ['unifiedTabs'],
  editorDrafts: ['openFilesByWorktree'],
  panes: ['terminalLayoutsByTabId'],
  scrollback: ['terminalLayoutsByTabId'],
  terminalRows: ['tabsByWorktree', 'unifiedTabs'],
  tabLabels: ['unifiedTabs', 'browserTabsByWorktree'],
  browserTabs: ['browserTabsByWorktree']
}

function collectUnkeptMapsForUnchangedWorkspace(
  key: string,
  workspace: WorkspaceLayout,
  record: WindowViewRecord,
  unkeptMaps: Set<WindowViewRecordMapName>
): void {
  const persistedGroups = workspace.groups.filter((group) => group.tabOrder.length > 0)
  const placedTabIds =
    record.lastFocusedAt || record.tabLabels
      ? new Set(persistedGroups.flatMap((group) => group.tabOrder))
      : null

  if (record.groups && !unkeptMaps.has('groups') && Object.hasOwn(record.groups, key)) {
    const sentGroups = record.groups[key]
    if (!sentGroups || persistedGroups.length === 0) {
      unkeptMaps.add('groups')
    } else {
      const byId = new Map(persistedGroups.map((group) => [group.id, group]))
      for (const [groupId, selection] of Object.entries(sentGroups)) {
        const group = byId.get(groupId)
        if (!group) {
          unkeptMaps.add('groups')
          break
        }
        const inOrder = new Set(group.tabOrder)
        if (
          (selection.activeTabId !== null && !inOrder.has(selection.activeTabId)) ||
          (selection.recentTabIds && selection.recentTabIds.some((tabId) => !inOrder.has(tabId)))
        ) {
          unkeptMaps.add('groups')
          break
        }
      }
    }
  }

  if (
    record.lastFocusedAt &&
    !unkeptMaps.has('lastFocusedAt') &&
    Object.hasOwn(record.lastFocusedAt, key)
  ) {
    const sent = record.lastFocusedAt[key]
    if (
      !sent ||
      Object.keys(sent).length === 0 ||
      Object.keys(sent).some((tabId) => !placedTabIds!.has(tabId))
    ) {
      unkeptMaps.add('lastFocusedAt')
    }
  }

  if (
    record.editorDrafts &&
    !unkeptMaps.has('editorDrafts') &&
    Object.hasOwn(record.editorDrafts, key)
  ) {
    const sent = record.editorDrafts[key]
    const fileKeys = new Set((workspace.editorFiles ?? []).map((file) => editorFileKey(file)))
    if (
      !sent ||
      Object.keys(sent).length === 0 ||
      Object.entries(sent).some(
        ([fileKey, draft]) =>
          !fileKeys.has(fileKey) ||
          (draft.dirtyDraftContent === undefined && draft.lastKnownDiskSignature === undefined)
      )
    ) {
      unkeptMaps.add('editorDrafts')
    }
  }

  if (record.tabLabels && !unkeptMaps.has('tabLabels') && Object.hasOwn(record.tabLabels, key)) {
    const sent = record.tabLabels[key]
    const nonTerminalPlaced = new Set(
      workspace.tabs
        .filter((tab) => tab.kind !== 'terminal' && placedTabIds!.has(tab.id))
        .map((tab) => tab.id)
    )
    if (
      !sent ||
      Object.keys(sent).length === 0 ||
      Object.keys(sent).some((tabId) => !nonTerminalPlaced.has(tabId))
    ) {
      unkeptMaps.add('tabLabels')
    }
  }

  if (
    record.browserTabs &&
    !unkeptMaps.has('browserTabs') &&
    Object.hasOwn(record.browserTabs, key)
  ) {
    const sent = record.browserTabs[key]
    const browserIds = new Set((workspace.browserTabs ?? []).map((tab) => tab.id))
    if (
      !sent ||
      Object.keys(sent).length === 0 ||
      Object.keys(sent).some((tabId) => !browserIds.has(tabId))
    ) {
      unkeptMaps.add('browserTabs')
    }
  }

  if (record.panes && !unkeptMaps.has('panes')) {
    for (const tab of workspace.tabs) {
      if (tab.kind !== 'terminal' || !Object.hasOwn(record.panes, tab.entityId)) {
        continue
      }
      const sent = record.panes[tab.entityId]
      const leafIds = new Set(collectLayoutLeafIdsInOrder(tab.panes.root))
      if (
        !sent ||
        (sent.activeLeafId !== null && !leafIds.has(sent.activeLeafId)) ||
        (sent.expandedLeafId !== null && !leafIds.has(sent.expandedLeafId))
      ) {
        unkeptMaps.add('panes')
        break
      }
    }
  }

  if (record.scrollback && !unkeptMaps.has('scrollback')) {
    for (const tab of workspace.tabs) {
      if (tab.kind !== 'terminal') {
        continue
      }
      for (const leafId of collectLayoutLeafIdsInOrder(tab.panes.root)) {
        if (!Object.hasOwn(record.scrollback, leafId)) {
          continue
        }
        const sent = record.scrollback[leafId]
        if (!sent || (sent.buffer === undefined && sent.scrollbackRef === undefined)) {
          unkeptMaps.add('scrollback')
          break
        }
      }
    }
  }
}

/**
 * Narrow a large `WindowViewRecord` for `windowViewPatchForMain`, also detecting any entries in
 * unchanged or absent workspaces that `saveWorkspaceLayout` would drop/normalize so `unkept`
 * matches a full-partition recompute.
 */
export function narrowWindowViewRecordForPatch(
  loaded: LoadedWorkspaceLayoutRead,
  stored: WorkspaceSessionState,
  own: WorkspaceSessionPatch,
  record: WindowViewRecord
): NarrowedPatchWindowViewRecord {
  const unkeptMaps = new Set<WindowViewRecordMapName>()
  if (
    record.workspaces.length <= MAX_SLICED_WORKSPACES ||
    Object.keys(stored.terminalSurfaceTombstonesByPaneKey ?? {}).length > 0
  ) {
    return { record, narrowed: false, unkeptMaps }
  }
  const narrowed = narrowWindowViewRecordFromLoaded(loaded, stored, own, record)
  if (narrowed === record) {
    return { record, narrowed: false, unkeptMaps }
  }
  const workspaces = loaded.layout.workspaces
  const changedSet = new Set(narrowed.workspaces)
  const checkPhantomWs = (
    mapName: WindowViewRecordMapName,
    sent: Record<string, unknown> | undefined
  ): void => {
    if (!sent || unkeptMaps.has(mapName)) {
      return
    }
    for (const key of Object.keys(sent)) {
      if (!Object.hasOwn(workspaces, key)) {
        unkeptMaps.add(mapName)
        return
      }
    }
  }
  checkPhantomWs('groups', record.groups)
  checkPhantomWs('lastFocusedAt', record.lastFocusedAt)
  checkPhantomWs('editorDrafts', record.editorDrafts)
  checkPhantomWs('tabLabels', record.tabLabels)
  checkPhantomWs('browserTabs', record.browserTabs)

  const checkUnknownKeys = (
    mapName: WindowViewRecordMapName,
    sent: Record<string, unknown> | undefined,
    known: ReadonlySet<string>
  ): void => {
    if (sent && !unkeptMaps.has(mapName) && Object.keys(sent).some((key) => !known.has(key))) {
      unkeptMaps.add(mapName)
    }
  }
  const knownRows = record.panes || record.terminalRows ? new Set<string>() : null
  const knownLeaves = record.scrollback ? new Set<string>() : null

  for (const [key, workspace] of Object.entries(workspaces)) {
    if (knownRows || knownLeaves) {
      for (const tab of workspace.tabs) {
        if (tab.kind !== 'terminal') {
          continue
        }
        knownRows?.add(tab.entityId)
        if (knownLeaves) {
          for (const leafId of collectLayoutLeafIdsInOrder(tab.panes.root)) {
            knownLeaves.add(leafId)
          }
        }
      }
    }
    if (!changedSet.has(key)) {
      collectUnkeptMapsForUnchangedWorkspace(key, workspace, record, unkeptMaps)
    }
  }
  if (knownRows) {
    checkUnknownKeys('panes', record.panes, knownRows)
    checkUnknownKeys('terminalRows', record.terminalRows, knownRows)
  }
  if (knownLeaves) {
    checkUnknownKeys('scrollback', record.scrollback, knownLeaves)
  }
  return { record: narrowed, narrowed: true, unkeptMaps }
}

/** Reconstruct exact full-record `unkept` entries from a narrowed patch's `kept` + `extraUnkeptMaps`. */
export function unkeptEntriesForNarrowedPatch(
  fullRecord: WindowViewRecord,
  narrowedRecord: WindowViewRecord,
  kept: WindowViewRecord | undefined,
  extraUnkeptMaps: ReadonlySet<WindowViewRecordMapName>
): Record<string, string[]> | undefined {
  const narrowedUnkept = kept ? unkeptViewRecordEntries(narrowedRecord, kept) : {}
  const unkeptFields = new Set(Object.keys(narrowedUnkept))
  for (const map of extraUnkeptMaps) {
    for (const field of VIEW_MAP_SOURCES[map]) {
      unkeptFields.add(field)
    }
  }
  if (unkeptFields.size === 0) {
    return undefined
  }
  const out: Record<string, Set<string>> = {}
  const add = (field: string, keys: readonly string[]): void => {
    const set = (out[field] ??= new Set())
    for (const key of keys) {
      set.add(key)
    }
  }
  for (const map of presentViewRecordMaps(fullRecord)) {
    const sources = VIEW_MAP_SOURCES[map]
    const mapUnkept =
      extraUnkeptMaps.has(map) ||
      (kept !== undefined &&
        sources.some((field) => unkeptFields.has(field)) &&
        Object.keys(
          unkeptViewRecordEntries(
            { workspaces: narrowedRecord.workspaces, [map]: narrowedRecord[map] },
            { workspaces: kept.workspaces, [map]: kept[map] }
          )
        ).length > 0)
    if (!mapUnkept) {
      continue
    }
    const sent = fullRecord[map]!
    for (const field of sources) {
      add(
        field,
        field === 'terminalLayoutsByTabId'
          ? Object.keys(fullRecord.panes ?? sent)
          : fullRecord.workspaces
      )
    }
  }
  return Object.fromEntries(Object.entries(out).map(([field, keys]) => [field, [...keys]]))
}
