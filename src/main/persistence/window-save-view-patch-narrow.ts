// Narrows large WindowViewRecords for windowViewPatchForMain while preserving exact `unkept` entries
// against the cached Loader output (catching normalized/dropped entries and absent keys).

import {
  presentViewRecordMaps,
  unkeptViewRecordEntries,
  type WindowViewRecord,
  type WindowViewRecordMapName
} from '../../shared/workspace-layout/persistence/window-view-record'
import type { LoadedWorkspaceLayoutRead } from '../../shared/workspace-layout/persistence/workspace-layout-load-types'
import { MAX_SLICED_WORKSPACES } from '../../shared/workspace-layout/persistence/workspace-layout-session-refs-cache'
import { collectLayoutLeafIdsInOrder } from '../../shared/workspace-layout/terminal-topology/terminal-pane-tree'
import type {
  WorkspaceSessionPatch,
  WorkspaceSessionState
} from '../../shared/workspace-session/workspace-session-state-types'
import { narrowWindowViewRecordFromLoaded } from './window-save-view-narrow'
import {
  collectUnkeptMapsForUnchangedWorkspace,
  markUnkeptKey
} from './window-save-view-patch-unkept'

export type NarrowedPatchWindowViewRecord = {
  record: WindowViewRecord
  /** True when narrowing succeeded (so `record` is a narrowed subset of the incoming record). */
  narrowed: boolean
  /** Exact keys per map that `saveWorkspaceLayout` drops or normalizes (for exact `unkept`). */
  unkeptKeysByMap: ReadonlyMap<WindowViewRecordMapName, ReadonlySet<string>>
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

const WORKSPACE_UNKEPT_MAPS = [
  'groups',
  'lastFocusedAt',
  'editorDrafts',
  'tabLabels',
  'browserTabs'
] as const

const KEY_SCOPED_UNKEPT_MAPS: ReadonlySet<WindowViewRecordMapName> = new Set([
  ...WORKSPACE_UNKEPT_MAPS,
  'panes'
])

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
  const unkeptKeysByMap = new Map<WindowViewRecordMapName, Set<string>>()
  if (
    record.workspaces.length <= MAX_SLICED_WORKSPACES ||
    Object.keys(stored.terminalSurfaceTombstonesByPaneKey ?? {}).length > 0
  ) {
    return { record, narrowed: false, unkeptKeysByMap }
  }
  const narrowed = narrowWindowViewRecordFromLoaded(loaded, stored, own, record)
  if (narrowed === record) {
    return { record, narrowed: false, unkeptKeysByMap }
  }
  const workspaces = loaded.layout.workspaces
  const changedSet = new Set(narrowed.workspaces)
  for (const mapName of WORKSPACE_UNKEPT_MAPS) {
    const sent = record[mapName]
    if (!sent) {
      continue
    }
    for (const key of Object.keys(sent)) {
      if (!Object.hasOwn(workspaces, key)) {
        markUnkeptKey(unkeptKeysByMap, mapName, key)
      }
    }
  }

  const checkUnknownKeys = (
    mapName: WindowViewRecordMapName,
    sent: Record<string, unknown> | undefined,
    known: ReadonlySet<string>
  ): void => {
    if (!sent) {
      return
    }
    const perKey = KEY_SCOPED_UNKEPT_MAPS.has(mapName)
    if (!perKey && unkeptKeysByMap.has(mapName)) {
      return
    }
    for (const key of Object.keys(sent)) {
      if (!known.has(key)) {
        markUnkeptKey(unkeptKeysByMap, mapName, key)
        if (!perKey) {
          return
        }
      }
    }
  }
  const hasScrollbackEntries =
    record.scrollback !== undefined && Object.keys(record.scrollback).length > 0
  const knownRows = record.panes || record.terminalRows ? new Set<string>() : null
  const knownLeaves = hasScrollbackEntries ? new Set<string>() : null

  for (const key in workspaces) {
    if (!Object.hasOwn(workspaces, key)) {
      continue
    }
    const workspace = workspaces[key]!
    if (knownRows || knownLeaves) {
      for (const tab of workspace.tabs) {
        if (tab.kind !== 'terminal') {
          continue
        }
        knownRows?.add(tab.entityId)
        if (knownLeaves) {
          const root = tab.panes.root
          if (root?.type === 'leaf') {
            knownLeaves.add(root.leafId)
          } else {
            for (const leafId of collectLayoutLeafIdsInOrder(root)) {
              knownLeaves.add(leafId)
            }
          }
        }
      }
    }
    if (!changedSet.has(key)) {
      collectUnkeptMapsForUnchangedWorkspace(key, workspace, record, unkeptKeysByMap)
    }
  }
  if (knownRows) {
    checkUnknownKeys('panes', record.panes, knownRows)
    checkUnknownKeys('terminalRows', record.terminalRows, knownRows)
  }
  if (knownLeaves) {
    checkUnknownKeys('scrollback', record.scrollback, knownLeaves)
  }
  return { record: narrowed, narrowed: true, unkeptKeysByMap }
}

/** Reconstruct exact full-record `unkept` entries from a narrowed patch's `kept` + `extraUnkeptKeysByMap`. */
export function unkeptEntriesForNarrowedPatch(
  fullRecord: WindowViewRecord,
  narrowedRecord: WindowViewRecord,
  kept: WindowViewRecord | undefined,
  extraUnkeptKeysByMap: ReadonlyMap<WindowViewRecordMapName, ReadonlySet<string>>
): Record<string, string[]> | undefined {
  const out: Record<string, Set<string>> = {}
  const add = (field: string, keys: Iterable<string>): void => {
    const set = (out[field] ??= new Set())
    for (const key of keys) {
      set.add(key)
    }
  }
  for (const map of presentViewRecordMaps(fullRecord)) {
    const narrowedMapUnkept = kept
      ? unkeptViewRecordEntries(
          { workspaces: narrowedRecord.workspaces, [map]: narrowedRecord[map] },
          { workspaces: kept.workspaces, [map]: kept[map] }
        )
      : {}
    const extraKeys = extraUnkeptKeysByMap.get(map)
    const sources = VIEW_MAP_SOURCES[map]
    const sent = fullRecord[map]!
    if (KEY_SCOPED_UNKEPT_MAPS.has(map)) {
      const narrowedKeys = narrowedMapUnkept[sources[0]!]
      if (!narrowedKeys?.length && !extraKeys?.size) {
        continue
      }
      const combined = new Set<string>(narrowedKeys ?? [])
      extraKeys?.forEach((key) => combined.add(key))
      const ordered = Object.keys(sent).filter((key) => combined.has(key))
      sources.forEach((field) => add(field, ordered))
      continue
    }
    if (!extraKeys?.size && Object.keys(narrowedMapUnkept).length === 0) {
      continue
    }
    for (const field of sources) {
      add(
        field,
        field === 'terminalLayoutsByTabId'
          ? Object.keys(fullRecord.panes ?? sent)
          : fullRecord.workspaces
      )
    }
  }
  return Object.keys(out).length === 0
    ? undefined
    : Object.fromEntries(Object.entries(out).map(([field, keys]) => [field, [...keys]]))
}
