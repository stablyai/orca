// Apply a WindowViewRecord onto an already-loaded SavedPartition read without whole-partition reload/resave.

import { structuralValuesEqual } from '#shared/collections/structural-value-equality'
import {
  presentViewRecordMaps,
  type WindowViewRecord
} from '#shared/workspace-layout/persistence/window-view-record'
import type { DesktopLayoutView } from '#shared/workspace-layout/persistence/workspace-layout-beside'
import type { LoadedWorkspaceLayoutRead } from '#shared/workspace-layout/persistence/workspace-layout-load-types'
import {
  wasFoldedRowAdopted,
  type TouchedSessionRecords
} from '#shared/workspace-layout/persistence/workspace-layout-record-patch'
import { saveWorkspaceFieldsForViewRecord } from '#shared/workspace-layout/persistence/workspace-layout-save-view-fields'
import { setSafeProp } from '#shared/workspace-layout/persistence/stored-record-fields'
import type {
  WorkspaceSessionPatch,
  WorkspaceSessionState
} from '#shared/workspace-session/workspace-session-state-types'
import { isLayoutSessionField } from '#shared/workspace-layout/persistence/workspace-layout-beside'
import { patchSlicedSession } from './terminal-topology/pane-admission/pane-admission-change'
import type { WorkspaceLayout } from '#shared/workspace-layout/workspace-layout-model'
import type { PartitionLoad } from '../runtime/terminal/surface/workspace-layout-partition-reload'
import { MAX_SLICED_WORKSPACES } from '#shared/workspace-layout/persistence/workspace-layout-session-refs-cache'
import {
  applyTerminalTabViewMaps,
  collectAffectedWorkspaces,
  fieldsForViewSave,
  normalizeBrowserTabsForWorkspace,
  normalizeEditorDraftsForWorkspace,
  normalizeGroupsForWorkspace,
  normalizeLastFocusedForWorkspace,
  normalizeTabLabelsForWorkspace,
  ownViewEntry
} from './window-save-view-cached-normalize'

export type CachedViewPatchAdvance = {
  /** Normalized view/fact maps to install on the saved partition cache after `store.patchWorkspaceSession`. */
  desktopViewMaps: Pick<DesktopLayoutView, 'groups' | 'lastFocusedAt' | 'panes' | 'editorDrafts'>
  facts: LoadedWorkspaceLayoutRead['facts']
  /** Workspaces whose saved records or view/fact maps actually changed. */
  changedWorkspaces: string[]
  /** False when an added visited owner or an adopted folded row requires a normal partition reload. */
  canAdvanceCache: boolean
}

export type CachedViewRecordMergeResult = {
  session: WorkspaceSessionState
  kept?: WindowViewRecord
  advance: CachedViewPatchAdvance
}

export function withMainLayoutFields<T extends WorkspaceSessionPatch>(
  save: T,
  joined: WorkspaceSessionState,
  fields: Iterable<string>
): T {
  const mains: Readonly<Record<string, unknown>> = joined
  const result: Record<string, unknown> = { ...save }
  for (const field of fields) {
    if (isLayoutSessionField(field)) {
      result[field] = mains[field]
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: every field is the save's own or main's stored session's, the same session type.
  return result as T
}

export function canReuseCachedPartitionForViewPatch(
  stored: WorkspaceSessionState,
  record: WindowViewRecord | undefined,
  hasMaps: boolean,
  cachedLoad: PartitionLoad | null
): cachedLoad is PartitionLoad {
  return (
    Boolean(record?.workspaces.length) &&
    hasMaps &&
    record!.workspaces.length > MAX_SLICED_WORKSPACES &&
    cachedLoad !== null &&
    cachedLoad.refs !== undefined &&
    cachedLoad.refs.subsumedByKey.size === 0 &&
    Object.keys(stored.terminalSurfaceTombstonesByPaneKey ?? {}).length === 0
  )
}

function setOrDelete<T>(target: Record<string, T>, key: string, value: T | undefined): void {
  if (value === undefined) {
    delete target[key]
  } else {
    setSafeProp(target, key, value)
  }
}

function pickKeptMap<T>(source: Record<string, T>, keys: readonly string[]): Record<string, T> {
  const out: Record<string, T> = {}
  for (const key of keys) {
    if (Object.hasOwn(source, key)) {
      setSafeProp(out, key, source[key]!)
    }
  }
  return out
}

type MergedMaps = {
  view: CachedViewPatchAdvance['desktopViewMaps']
  facts: CachedViewPatchAdvance['facts']
}

/** The cached maps, with a copy of each one the record replaces entries in. */
function copyRecordedMaps(
  record: WindowViewRecord,
  cachedRead: LoadedWorkspaceLayoutRead
): MergedMaps {
  const { desktopView, facts } = cachedRead
  return {
    view: {
      groups: record.groups ? { ...desktopView.groups } : desktopView.groups,
      lastFocusedAt: record.lastFocusedAt
        ? { ...desktopView.lastFocusedAt }
        : desktopView.lastFocusedAt,
      panes: record.panes ? { ...desktopView.panes } : desktopView.panes,
      editorDrafts: record.editorDrafts ? { ...desktopView.editorDrafts } : desktopView.editorDrafts
    },
    facts: {
      tabLabels: record.tabLabels ? { ...facts.tabLabels } : facts.tabLabels,
      terminalRows: record.terminalRows ? { ...facts.terminalRows } : facts.terminalRows,
      scrollback: record.scrollback ? { ...facts.scrollback } : facts.scrollback,
      browserTabs: record.browserTabs ? { ...facts.browserTabs } : facts.browserTabs
    }
  }
}

function keptRecord(
  record: WindowViewRecord,
  { view, facts }: MergedMaps,
  rowIds: readonly string[],
  leafIds: readonly string[]
): WindowViewRecord {
  const keys = record.workspaces
  return {
    workspaces: [...keys],
    ...(record.groups ? { groups: pickKeptMap(view.groups, keys) } : {}),
    ...(record.lastFocusedAt ? { lastFocusedAt: pickKeptMap(view.lastFocusedAt, keys) } : {}),
    ...(record.editorDrafts ? { editorDrafts: pickKeptMap(view.editorDrafts, keys) } : {}),
    ...(record.tabLabels ? { tabLabels: pickKeptMap(facts.tabLabels, keys) } : {}),
    ...(record.browserTabs ? { browserTabs: pickKeptMap(facts.browserTabs, keys) } : {}),
    ...(record.panes ? { panes: pickKeptMap(view.panes, rowIds) } : {}),
    ...(record.terminalRows ? { terminalRows: pickKeptMap(facts.terminalRows, rowIds) } : {}),
    ...(record.scrollback ? { scrollback: pickKeptMap(facts.scrollback, leafIds) } : {})
  }
}

export function mergeViewRecordWithCachedRead(args: {
  stored: WorkspaceSessionState
  saved: WorkspaceSessionState
  own: WorkspaceSessionPatch
  record: WindowViewRecord
  cachedRead: LoadedWorkspaceLayoutRead
  touched?: TouchedSessionRecords
  computeKept: boolean
}): CachedViewRecordMergeResult {
  const { stored, saved, record, cachedRead, touched, computeKept } = args
  const { layout, desktopView, facts } = cachedRead
  const presentMaps = presentViewRecordMaps(record)
  const hasStoredRowList = (key: string): boolean =>
    Boolean(stored.tabsByWorktree && Object.hasOwn(stored.tabsByWorktree, key))
  const addedVisitedOwners = Object.keys(saved.lastVisitedAtByWorktreeId ?? {}).filter(
    (key) => Object.hasOwn(layout.workspaces, key) && !hasStoredRowList(key)
  )
  const { affectedKeys, recordKeySet } = collectAffectedWorkspaces(
    layout.workspaces,
    record,
    addedVisitedOwners
  )

  const merged = copyRecordedMaps(record, cachedRead)
  const changedKeys = new Set<string>(addedVisitedOwners)
  const keptRowIds: string[] = []
  const keptLeafIds: string[] = []
  const needKeptRows =
    computeKept && (record.panes !== undefined || record.terminalRows !== undefined)
  const needKeptLeaves = computeKept && record.scrollback !== undefined

  for (const key of affectedKeys) {
    const workspace = layout.workspaces[key]!
    const inRecord = recordKeySet.has(key)
    const mergeEntry = <T>(
      target: Record<string, T>,
      cached: Record<string, T>,
      sent: Record<string, T> | undefined,
      normalize: (workspace: WorkspaceLayout, sent: T | undefined) => T | undefined
    ): void => {
      if (!sent) {
        return
      }
      const next = normalize(workspace, ownViewEntry(sent, key))
      if (!structuralValuesEqual(ownViewEntry(cached, key), next)) {
        changedKeys.add(key)
      }
      setOrDelete(target, key, next)
    }
    if (inRecord) {
      mergeEntry(merged.view.groups, desktopView.groups, record.groups, normalizeGroupsForWorkspace)
      mergeEntry(
        merged.view.lastFocusedAt,
        desktopView.lastFocusedAt,
        record.lastFocusedAt,
        normalizeLastFocusedForWorkspace
      )
      mergeEntry(
        merged.view.editorDrafts,
        desktopView.editorDrafts,
        record.editorDrafts,
        normalizeEditorDraftsForWorkspace
      )
      mergeEntry(
        merged.facts.tabLabels,
        facts.tabLabels,
        record.tabLabels,
        normalizeTabLabelsForWorkspace
      )
      mergeEntry(
        merged.facts.browserTabs,
        facts.browserTabs,
        record.browserTabs,
        normalizeBrowserTabsForWorkspace
      )
    }
    if (record.panes || record.terminalRows || record.scrollback) {
      applyTerminalTabViewMaps(
        key,
        workspace,
        inRecord,
        record,
        cachedRead,
        merged.view.panes,
        merged.facts.terminalRows,
        merged.facts.scrollback,
        changedKeys,
        keptRowIds,
        keptLeafIds,
        needKeptRows,
        needKeptLeaves
      )
    }
  }

  const changedWorkspaces = [...changedKeys]
  const fields = fieldsForViewSave(presentMaps, addedVisitedOwners.length > 0)
  let session = stored
  if (changedWorkspaces.length > 0 && fields.size > 0) {
    const addedOwners = new Set(addedVisitedOwners)
    const before = saveWorkspaceFieldsForViewRecord(
      changedWorkspaces,
      cachedRead,
      fields,
      hasStoredRowList
    )
    const after = saveWorkspaceFieldsForViewRecord(
      changedWorkspaces,
      { layout, desktopView: { ...desktopView, ...merged.view }, facts: merged.facts },
      fields,
      (key) => hasStoredRowList(key) || addedOwners.has(key)
    )
    session = patchSlicedSession(stored, before, after, touched)
  }

  return {
    session,
    kept:
      computeKept && presentMaps.length > 0
        ? keptRecord(record, merged, keptRowIds, keptLeafIds)
        : undefined,
    advance: {
      desktopViewMaps: merged.view,
      facts: merged.facts,
      changedWorkspaces,
      canAdvanceCache: addedVisitedOwners.length === 0 && !wasFoldedRowAdopted(session)
    }
  }
}
