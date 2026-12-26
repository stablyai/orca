// Narrows large WindowViewRecords for windowViewPatchForMain while preserving exact `unkept` entries
// against the cached Loader output (catching normalized/dropped entries and absent keys).

import { editorFileKey } from '../../shared/workspace-layout/editor-tabs/workspace-layout-editor-tab-file'
import {
  presentViewRecordMaps,
  unkeptViewRecordEntries,
  type WindowViewRecord,
  type WindowViewRecordMapName
} from '../../shared/workspace-layout/persistence/window-view-record'
import { EDITOR_DRAFT_FIELDS } from '../../shared/workspace-layout/persistence/workspace-layout-beside'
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

function markUnkeptKey(
  unkeptKeysByMap: Map<WindowViewRecordMapName, Set<string>>,
  mapName: WindowViewRecordMapName,
  key: string
): void {
  const keys = unkeptKeysByMap.get(mapName) ?? new Set<string>()
  keys.add(key)
  unkeptKeysByMap.set(mapName, keys)
}

function isMissingOrHasUnknownKey(
  sent: Record<string, unknown> | undefined,
  allowed: ReadonlySet<string>
): boolean {
  if (!sent) {
    return true
  }
  const keys = Object.keys(sent)
  return keys.length === 0 || keys.some((k) => !allowed.has(k))
}

function collectUnkeptMapsForUnchangedWorkspace(
  key: string,
  workspace: WorkspaceLayout,
  record: WindowViewRecord,
  unkeptKeysByMap: Map<WindowViewRecordMapName, Set<string>>
): void {
  const persistedGroups = workspace.groups.filter((group) => group.tabOrder.length > 0)
  const placedTabIds =
    record.lastFocusedAt || record.tabLabels
      ? new Set(persistedGroups.flatMap((group) => group.tabOrder))
      : null

  if (record.groups && Object.hasOwn(record.groups, key)) {
    const sentGroups = record.groups[key]
    if (!sentGroups || persistedGroups.length === 0) {
      markUnkeptKey(unkeptKeysByMap, 'groups', key)
    } else {
      const byId = new Map(persistedGroups.map((group) => [group.id, group]))
      for (const [groupId, selection] of Object.entries(sentGroups)) {
        const group = byId.get(groupId)
        if (!group) {
          markUnkeptKey(unkeptKeysByMap, 'groups', key)
          break
        }
        const inOrder = new Set(group.tabOrder)
        if (
          (selection.activeTabId !== null && !inOrder.has(selection.activeTabId)) ||
          (selection.recentTabIds && selection.recentTabIds.some((tabId) => !inOrder.has(tabId)))
        ) {
          markUnkeptKey(unkeptKeysByMap, 'groups', key)
          break
        }
      }
    }
  }

  if (
    record.lastFocusedAt &&
    Object.hasOwn(record.lastFocusedAt, key) &&
    isMissingOrHasUnknownKey(record.lastFocusedAt[key], placedTabIds!)
  ) {
    markUnkeptKey(unkeptKeysByMap, 'lastFocusedAt', key)
  }

  if (record.editorDrafts && Object.hasOwn(record.editorDrafts, key)) {
    const sent = record.editorDrafts[key]
    const fileKeys = new Set((workspace.editorFiles ?? []).map((file) => editorFileKey(file)))
    if (
      isMissingOrHasUnknownKey(sent, fileKeys) ||
      Object.values(sent!).some((draft) =>
        EDITOR_DRAFT_FIELDS.every((field) => draft[field] === undefined)
      )
    ) {
      markUnkeptKey(unkeptKeysByMap, 'editorDrafts', key)
    }
  }

  if (record.tabLabels && Object.hasOwn(record.tabLabels, key)) {
    const nonTerminalPlaced = new Set(
      workspace.tabs
        .filter((tab) => tab.kind !== 'terminal' && placedTabIds!.has(tab.id))
        .map((tab) => tab.id)
    )
    if (isMissingOrHasUnknownKey(record.tabLabels[key], nonTerminalPlaced)) {
      markUnkeptKey(unkeptKeysByMap, 'tabLabels', key)
    }
  }

  if (record.browserTabs && Object.hasOwn(record.browserTabs, key)) {
    const browserIds = new Set((workspace.browserTabs ?? []).map((tab) => tab.id))
    if (isMissingOrHasUnknownKey(record.browserTabs[key], browserIds)) {
      markUnkeptKey(unkeptKeysByMap, 'browserTabs', key)
    }
  }

  if (record.panes) {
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
        markUnkeptKey(unkeptKeysByMap, 'panes', tab.entityId)
      }
    }
  }

  if (record.scrollback && !unkeptKeysByMap.has('scrollback')) {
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
          markUnkeptKey(unkeptKeysByMap, 'scrollback', leafId)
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
