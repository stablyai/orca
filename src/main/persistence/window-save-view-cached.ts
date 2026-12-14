// Apply a WindowViewRecord onto an already-loaded SavedPartition read without whole-partition reload/resave.

import type { ExecutionHostId } from '../../shared/execution-host/execution-host'
import { structuralValuesEqual } from '../../shared/collections/structural-value-equality'
import {
  presentViewRecordMaps,
  type WindowViewRecord
} from '../../shared/workspace-layout/persistence/window-view-record'
import type { DesktopLayoutView } from '../../shared/workspace-layout/persistence/workspace-layout-beside'
import type { LoadedWorkspaceLayoutRead } from '../../shared/workspace-layout/persistence/workspace-layout-load-types'
import {
  wasFoldedRowAdopted,
  type TouchedSessionRecords
} from '../../shared/workspace-layout/persistence/workspace-layout-record-patch'
import { saveWorkspaceFieldsForViewRecord } from '../../shared/workspace-layout/persistence/workspace-layout-save-view-fields'
import { setSafeProp } from '../../shared/workspace-layout/persistence/stored-record-fields'
import type {
  WorkspaceSessionPatch,
  WorkspaceSessionState
} from '../../shared/workspace-session/workspace-session-state-types'
import { isLayoutSessionField } from '../../shared/workspace-layout/persistence/workspace-layout-beside'
import type { ShutdownReconnectFacts } from '../runtime/terminal/recovery/shutdown-reconnect-facts'
import { patchSlicedSession } from './terminal-topology/pane-admission/pane-admission-change'
import type { PartitionLoad } from '../runtime/terminal/surface/workspace-layout-partition-reload'
import { MAX_SLICED_WORKSPACES } from '../../shared/workspace-layout/persistence/workspace-layout-session-refs-cache'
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
  /** True when visited-row-owner addition or folded-row adoption requires normal partition reload. */
  canAdvanceCache: boolean
}

export type CachedViewRecordMergeResult = {
  session: WorkspaceSessionState
  kept?: WindowViewRecord
  advance: CachedViewPatchAdvance
}

export type ReconnectFactsFor = (
  session: WorkspaceSessionState,
  partition: ExecutionHostId
) => ShutdownReconnectFacts

export const RECONNECT_FACT_FIELDS = [
  'activeWorktreeIdsOnShutdown',
  'remoteSessionIdsByTabId',
  'activeConnectionIdsAtShutdown'
] as const satisfies readonly (keyof ShutdownReconnectFacts)[]

export function withReconnectFacts<T extends WorkspaceSessionPatch>(
  session: T,
  facts: ShutdownReconnectFacts,
  fields: readonly (keyof ShutdownReconnectFacts)[]
): T {
  const next: T = { ...session }
  for (const field of fields) {
    if (facts[field] === undefined) {
      delete next[field]
    } else {
      Object.assign(next, { [field]: facts[field] })
    }
  }
  return next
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
  const presentMaps = presentViewRecordMaps(record)
  const storedOwners = stored.tabsByWorktree
  const visited = saved.lastVisitedAtByWorktreeId
  const addedVisitedOwners: string[] = []
  if (visited) {
    for (const key of Object.keys(visited)) {
      if (
        Object.hasOwn(cachedRead.layout.workspaces, key) &&
        !(storedOwners && Object.hasOwn(storedOwners, key))
      ) {
        addedVisitedOwners.push(key)
      }
    }
  }
  const { affectedKeys, recordKeySet } = collectAffectedWorkspaces(
    cachedRead.layout.workspaces,
    record,
    addedVisitedOwners
  )
  const groups = record.groups
    ? { ...cachedRead.desktopView.groups }
    : cachedRead.desktopView.groups
  const lastFocusedAt = record.lastFocusedAt
    ? { ...cachedRead.desktopView.lastFocusedAt }
    : cachedRead.desktopView.lastFocusedAt
  const editorDrafts = record.editorDrafts
    ? { ...cachedRead.desktopView.editorDrafts }
    : cachedRead.desktopView.editorDrafts
  const panes = record.panes ? { ...cachedRead.desktopView.panes } : cachedRead.desktopView.panes
  const tabLabels = record.tabLabels
    ? { ...cachedRead.facts.tabLabels }
    : cachedRead.facts.tabLabels
  const browserTabs = record.browserTabs
    ? { ...cachedRead.facts.browserTabs }
    : cachedRead.facts.browserTabs
  const terminalRows = record.terminalRows
    ? { ...cachedRead.facts.terminalRows }
    : cachedRead.facts.terminalRows
  const scrollback = record.scrollback
    ? { ...cachedRead.facts.scrollback }
    : cachedRead.facts.scrollback

  const changedKeys = new Set<string>(addedVisitedOwners)
  const keptRowIds: string[] = []
  const keptLeafIds: string[] = []
  const needKeptRows =
    computeKept && (record.panes !== undefined || record.terminalRows !== undefined)
  const needKeptLeaves = computeKept && record.scrollback !== undefined

  for (const key of affectedKeys) {
    const workspace = cachedRead.layout.workspaces[key]!
    const inRecord = recordKeySet.has(key)
    if (record.groups && inRecord) {
      const next = normalizeGroupsForWorkspace(workspace, ownViewEntry(record.groups, key))
      if (!structuralValuesEqual(ownViewEntry(cachedRead.desktopView.groups, key), next)) {
        changedKeys.add(key)
      }
      setOrDelete(groups, key, next)
    }
    if (record.lastFocusedAt && inRecord) {
      const next = normalizeLastFocusedForWorkspace(
        workspace,
        ownViewEntry(record.lastFocusedAt, key)
      )
      if (!structuralValuesEqual(ownViewEntry(cachedRead.desktopView.lastFocusedAt, key), next)) {
        changedKeys.add(key)
      }
      setOrDelete(lastFocusedAt, key, next)
    }
    if (record.editorDrafts && inRecord) {
      const next = normalizeEditorDraftsForWorkspace(
        workspace,
        ownViewEntry(record.editorDrafts, key)
      )
      if (!structuralValuesEqual(ownViewEntry(cachedRead.desktopView.editorDrafts, key), next)) {
        changedKeys.add(key)
      }
      setOrDelete(editorDrafts, key, next)
    }
    if (record.tabLabels && inRecord) {
      const next = normalizeTabLabelsForWorkspace(workspace, ownViewEntry(record.tabLabels, key))
      if (!structuralValuesEqual(ownViewEntry(cachedRead.facts.tabLabels, key), next)) {
        changedKeys.add(key)
      }
      setOrDelete(tabLabels, key, next)
    }
    if (record.browserTabs && inRecord) {
      const next = normalizeBrowserTabsForWorkspace(
        workspace,
        ownViewEntry(record.browserTabs, key)
      )
      if (!structuralValuesEqual(ownViewEntry(cachedRead.facts.browserTabs, key), next)) {
        changedKeys.add(key)
      }
      setOrDelete(browserTabs, key, next)
    }
    if (record.panes || record.terminalRows || record.scrollback) {
      applyTerminalTabViewMaps(
        key,
        workspace,
        inRecord,
        record,
        cachedRead,
        panes,
        terminalRows,
        scrollback,
        changedKeys,
        keptRowIds,
        keptLeafIds,
        needKeptRows,
        needKeptLeaves
      )
    }
  }

  const nextDesktopViewMaps = { groups, lastFocusedAt, panes, editorDrafts }
  const nextFacts = { tabLabels, terminalRows, scrollback, browserTabs }
  const changedList = [...changedKeys]
  const fields = fieldsForViewSave(presentMaps, addedVisitedOwners.length > 0)

  let session = stored
  if (changedList.length > 0 && fields.size > 0) {
    const addedSet = new Set(addedVisitedOwners)
    const beforeHasOwner = (key: string) =>
      Boolean(storedOwners && Object.hasOwn(storedOwners, key))
    const afterHasOwner = (key: string) => beforeHasOwner(key) || addedSet.has(key)
    const beforePartial = saveWorkspaceFieldsForViewRecord(
      changedList,
      cachedRead,
      fields,
      beforeHasOwner
    )
    const afterPartial = saveWorkspaceFieldsForViewRecord(
      changedList,
      {
        layout: cachedRead.layout,
        desktopView: { ...cachedRead.desktopView, ...nextDesktopViewMaps },
        facts: nextFacts
      },
      fields,
      afterHasOwner
    )
    session = patchSlicedSession(stored, beforePartial, afterPartial, touched)
  }

  let kept: WindowViewRecord | undefined
  if (computeKept && presentMaps.length > 0) {
    kept = {
      workspaces: [...record.workspaces],
      ...(record.groups ? { groups: pickKeptMap(groups, record.workspaces) } : {}),
      ...(record.lastFocusedAt
        ? { lastFocusedAt: pickKeptMap(lastFocusedAt, record.workspaces) }
        : {}),
      ...(record.editorDrafts
        ? { editorDrafts: pickKeptMap(editorDrafts, record.workspaces) }
        : {}),
      ...(record.tabLabels ? { tabLabels: pickKeptMap(tabLabels, record.workspaces) } : {}),
      ...(record.browserTabs ? { browserTabs: pickKeptMap(browserTabs, record.workspaces) } : {}),
      ...(record.panes ? { panes: pickKeptMap(panes, keptRowIds) } : {}),
      ...(record.terminalRows ? { terminalRows: pickKeptMap(terminalRows, keptRowIds) } : {}),
      ...(record.scrollback ? { scrollback: pickKeptMap(scrollback, keptLeafIds) } : {})
    }
  }

  return {
    session,
    kept,
    advance: {
      desktopViewMaps: nextDesktopViewMaps,
      facts: nextFacts,
      changedWorkspaces: changedList,
      canAdvanceCache: addedVisitedOwners.length === 0 && !wasFoldedRowAdopted(session)
    }
  }
}
