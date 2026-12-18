import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { structuralValuesEqual } from '../../../../../shared/collections/structural-value-equality'
import { isLayoutSessionField } from '../../../../../shared/workspace-layout/persistence/workspace-layout-beside'
import {
  presentViewRecordMaps,
  viewRecordWorkspacesOf,
  windowViewRecordOf,
  withWindowViewRecord,
  type WindowViewRecord,
  type WindowViewRecordMapName
} from '../../../../../shared/workspace-layout/persistence/window-view-record'
import { loadWorkspaceLayoutWithoutReport } from '../../../../../shared/workspace-layout/persistence/workspace-layout-load'
import { nameBasedLoadContext } from '../../../../../shared/workspace-layout/persistence/workspace-layout-minted-ids'
import {
  diffJsonValues,
  MAX_LAYOUT_CACHE_ORACLE_WORKSPACES
} from '../../../../../shared/workspace-layout/layout-cache-oracle-diff'
import type { WorkspaceSessionEntriesPatch } from '../../../../../shared/workspace-session/workspace-session-entries-patch'
import { isWorkspaceSessionRecord } from '../../../../../shared/workspace-session/workspace-session-host-records'
import type {
  WorkspaceSessionPatch,
  WorkspaceSessionState
} from '../../../../../shared/workspace-session/workspace-session-state-types'
import {
  failRendererLayoutCacheOracle,
  isRendererLayoutCacheOracleEnabled
} from '../../../runtime/workspace-layout/testing/renderer-open-files-oracle-harness'
import { workspaceMembership } from '../../../../../shared/workspace-layout/persistence/workspace-layout-load-slice'
import { ownWorkspaceKeys } from '../ownership/own-workspace-entries'

export function changedVisitWorkspacesOf(patch: WorkspaceSessionEntriesPatch): Set<string> {
  const keys = new Set<string>(Object.keys(patch.fields.lastVisitedAtByWorktreeId ?? {}))
  const visitEntries = patch.entries.lastVisitedAtByWorktreeId
  if (visitEntries) {
    for (const key of Object.keys(visitEntries.set)) {
      keys.add(key)
    }
  }
  return keys
}

export function filterInitialSeededWorkspaces(
  workspaces: ReadonlySet<string>,
  windowState: WorkspaceSessionState,
  changedVisitWorkspaces: ReadonlySet<string>
): Set<string> {
  return new Set(
    [...workspaces].filter(
      (key) => workspaceMembership(windowState, key) !== 0 || changedVisitWorkspaces.has(key)
    )
  )
}

/** Main treats `workspaces` as a key set, so equality and oracle checks compare it order-insensitively. */
export function withSortedViewWorkspaces(
  record: WindowViewRecord | undefined
): WindowViewRecord | undefined {
  return record ? { ...record, workspaces: [...record.workspaces].sort() } : undefined
}

export function hasWindowViewRecordMaps(view: WindowViewRecord): boolean {
  return (
    view.groups !== undefined ||
    view.lastFocusedAt !== undefined ||
    view.editorDrafts !== undefined ||
    view.panes !== undefined ||
    view.scrollback !== undefined ||
    view.terminalRows !== undefined ||
    view.tabLabels !== undefined ||
    view.browserTabs !== undefined
  )
}

export function isUnchangedWindowView(
  previousView: WindowViewRecord | null,
  rawView: WindowViewRecord,
  workspaces: ReadonlySet<string> | null
): boolean {
  return (
    previousView !== null &&
    workspaces !== null &&
    previousView.workspaces.length === workspaces.size &&
    previousView.workspaces.every((key) => workspaces.has(key)) &&
    structuralValuesEqual(withSortedViewWorkspaces(previousView), withSortedViewWorkspaces(rawView))
  )
}

const WORKSPACE_KEYED_VIEW_MAPS = [
  'groups',
  'lastFocusedAt',
  'editorDrafts',
  'tabLabels',
  'browserTabs'
] as const satisfies readonly WindowViewRecordMapName[]

const ROW_OR_LEAF_VIEW_MAPS = [
  'panes',
  'terminalRows',
  'scrollback'
] as const satisfies readonly WindowViewRecordMapName[]

const isEmptyOptionalRecord = (v: unknown): boolean =>
  v === undefined || (typeof v === 'object' && v !== null && Object.keys(v).length === 0)

function sameOptionalViewEntry(prev: unknown, next: unknown): boolean {
  if (prev === next) {
    return true
  }
  if (isEmptyOptionalRecord(prev) && isEmptyOptionalRecord(next)) {
    return true
  }
  return structuralValuesEqual(prev, next)
}

function pickWorkspaceKeys<T>(
  source: Record<string, T> | undefined,
  keys: readonly string[]
): Record<string, T> {
  const out: Record<string, T> = {}
  if (!source) {
    return out
  }
  for (const key of keys) {
    if (Object.hasOwn(source, key)) {
      out[key] = source[key]!
    }
  }
  return out
}

/**
 * Prune unchanged view maps and unchanged workspaces from `rawView` when `previousView` covers the
 * same workspace set. Any kept map retains entries for every workspace left in `workspaces` so main's
 * `withWindowViewRecord` never clears an unchanged map on a workspace kept for another map or visit.
 */
export function pruneUnchangedWindowView(
  previousView: WindowViewRecord | null,
  rawView: WindowViewRecord,
  workspaces: ReadonlySet<string> | null,
  changedVisitWorkspaces: ReadonlySet<string>
): WindowViewRecord | undefined {
  if (
    previousView === null ||
    workspaces === null ||
    previousView.workspaces.length !== workspaces.size ||
    !previousView.workspaces.every((key) => workspaces.has(key))
  ) {
    return rawView
  }
  const present = presentViewRecordMaps(rawView)
  if (present.length === 0) {
    return changedVisitWorkspaces.size > 0 ? { workspaces: [...changedVisitWorkspaces] } : undefined
  }
  const changedMaps = new Set<WindowViewRecordMapName>()
  const dirtyWorkspaces = new Set<string>(changedVisitWorkspaces)
  let hasRowOrLeafChange = false
  for (const map of ROW_OR_LEAF_VIEW_MAPS) {
    if (rawView[map] === undefined) {
      continue
    }
    if (!sameOptionalViewEntry(previousView[map], rawView[map])) {
      changedMaps.add(map)
      hasRowOrLeafChange = true
    }
  }
  for (const map of WORKSPACE_KEYED_VIEW_MAPS) {
    const nextMap = rawView[map]
    if (nextMap === undefined) {
      continue
    }
    const prevMap = previousView[map]
    let mapChanged = false
    for (const key of rawView.workspaces) {
      const prevVal = prevMap && Object.hasOwn(prevMap, key) ? prevMap[key] : undefined
      const nextVal = Object.hasOwn(nextMap, key) ? nextMap[key] : undefined
      if (!sameOptionalViewEntry(prevVal, nextVal)) {
        mapChanged = true
        dirtyWorkspaces.add(key)
      }
    }
    if (mapChanged) {
      changedMaps.add(map)
    }
  }
  if (changedMaps.size === 0) {
    return dirtyWorkspaces.size > 0 ? { workspaces: [...dirtyWorkspaces] } : undefined
  }
  // Keep every covered workspace when a row/leaf-keyed map changed so row/leaf-to-workspace ownership stays exact.
  const keptWorkspaces = hasRowOrLeafChange
    ? rawView.workspaces
    : rawView.workspaces.filter((key) => dirtyWorkspaces.has(key))
  if (keptWorkspaces.length === 0) {
    return undefined
  }
  if (changedMaps.size === present.length && keptWorkspaces.length === rawView.workspaces.length) {
    return rawView
  }
  return {
    workspaces: keptWorkspaces,
    ...(changedMaps.has('groups')
      ? { groups: pickWorkspaceKeys(rawView.groups, keptWorkspaces) }
      : {}),
    ...(changedMaps.has('lastFocusedAt')
      ? { lastFocusedAt: pickWorkspaceKeys(rawView.lastFocusedAt, keptWorkspaces) }
      : {}),
    ...(changedMaps.has('editorDrafts')
      ? { editorDrafts: pickWorkspaceKeys(rawView.editorDrafts, keptWorkspaces) }
      : {}),
    ...(changedMaps.has('tabLabels')
      ? { tabLabels: pickWorkspaceKeys(rawView.tabLabels, keptWorkspaces) }
      : {}),
    ...(changedMaps.has('browserTabs')
      ? { browserTabs: pickWorkspaceKeys(rawView.browserTabs, keptWorkspaces) }
      : {}),
    ...(changedMaps.has('panes') ? { panes: rawView.panes } : {}),
    ...(changedMaps.has('terminalRows') ? { terminalRows: rawView.terminalRows } : {}),
    ...(changedMaps.has('scrollback') ? { scrollback: rawView.scrollback } : {})
  }
}

/** In test/e2e with the layout-cache oracle enabled, verify applying `pruned` matches applying `rawView` to `previous`. */
export function verifyPrunedWindowViewOracle(
  hostId: ExecutionHostId,
  previous: WorkspaceSessionState,
  rawView: WindowViewRecord,
  pruned: WindowViewRecord | undefined
): void {
  if (
    (import.meta.env.MODE !== 'e2e' && import.meta.env.MODE !== 'test') ||
    !isRendererLayoutCacheOracleEnabled() ||
    pruned === rawView ||
    ownWorkspaceKeys(previous.tabsByWorktree ?? {}).length > MAX_LAYOUT_CACHE_ORACLE_WORKSPACES
  ) {
    return
  }
  const base = loadWorkspaceLayoutWithoutReport(hostId, previous, nameBasedLoadContext())
  const expected = withWindowViewRecord(base, rawView, previous)
  const actual = pruned ? withWindowViewRecord(base, pruned, previous) : base
  const diffs = [
    ...diffJsonValues('prunedView.desktopView', actual.desktopView, expected.desktopView),
    ...diffJsonValues('prunedView.facts', actual.facts, expected.facts)
  ]
  if (diffs.length > 0) {
    failRendererLayoutCacheOracle('renderer-pruned-window-view-parity', `host=${hostId}`, diffs)
  }
}

/** Merge only the changed layout entries of a keyed diff onto the partition's window copy. */
export function buildKeyedLayoutSlice(
  previous: WorkspaceSessionPatch,
  patch: WorkspaceSessionEntriesPatch
): WorkspaceSessionPatch | null {
  const previousFields: Readonly<Record<string, unknown>> = previous
  const layoutSlice: WorkspaceSessionPatch = {}
  let hasLayoutChange = false
  for (const [field, changes] of Object.entries(patch.entries)) {
    if (!changes || !isLayoutSessionField(field)) {
      continue
    }
    if (Object.keys(changes.set).length === 0 && changes.remove.length === 0) {
      continue
    }
    hasLayoutChange = true
    const prevField = previousFields[field]
    const nextField: Record<string, unknown> = isWorkspaceSessionRecord(prevField)
      ? { ...prevField }
      : {}
    for (const key of changes.remove) {
      delete nextField[key]
    }
    Object.assign(nextField, changes.set)
    Reflect.set(layoutSlice, field, nextField)
  }
  return hasLayoutChange ? layoutSlice : null
}

/** In test/e2e with the layout-cache oracle enabled, check the indexed view matches full `windowViewRecordOf`. */
export function verifyWindowViewRecordOracle(
  hostId: ExecutionHostId,
  previous: WorkspaceSessionPatch | undefined,
  windowState: WorkspaceSessionState,
  patch: WorkspaceSessionEntriesPatch,
  changed: ReadonlySet<string>,
  rawView: WindowViewRecord | undefined,
  initialSeededVisitWorkspaces?: ReadonlySet<string>
): void {
  if (
    (import.meta.env.MODE !== 'e2e' && import.meta.env.MODE !== 'test') ||
    !isRendererLayoutCacheOracleEnabled() ||
    ownWorkspaceKeys(windowState.tabsByWorktree ?? {}).length > MAX_LAYOUT_CACHE_ORACLE_WORKSPACES
  ) {
    return
  }
  const rawExpectedWorkspaces = viewRecordWorkspacesOf([previous ?? {}, windowState], patch)
  const expectedWorkspaces =
    initialSeededVisitWorkspaces && rawExpectedWorkspaces
      ? filterInitialSeededWorkspaces(
          rawExpectedWorkspaces,
          windowState,
          initialSeededVisitWorkspaces
        )
      : rawExpectedWorkspaces
  const expectedView =
    expectedWorkspaces?.size === 0
      ? undefined
      : windowViewRecordOf(
          hostId,
          windowState,
          expectedWorkspaces && [...expectedWorkspaces],
          changed
        )
  const diffs = diffJsonValues(
    'windowViewRecord',
    withSortedViewWorkspaces(rawView),
    withSortedViewWorkspaces(expectedView)
  )
  if (diffs.length > 0) {
    failRendererLayoutCacheOracle('renderer-window-view-record-parity', `host=${hostId}`, diffs)
  }
}
