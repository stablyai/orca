// The workspaces a window save changes in a main-owned layout. Its layout fields are main's own merge, which already names the keys it wrote; of the window's other fields only one is read per workspace.

import { structuralValuesEqual } from '../../shared/collections/structural-value-equality'
import { parsePaneKey } from '../../shared/workspace-layout/stable-pane-id'
import {
  rowShareRef,
  worktreeShareRef
} from '../../shared/workspace-layout/persistence/workspace-layout-load-slice'
import type { TouchedSessionRecords } from '../../shared/workspace-layout/persistence/workspace-layout-record-patch'
import type { WorkspaceSessionEntriesPatch } from '../../shared/workspace-session/workspace-session-entries-patch'
import { isLayoutField } from './window-save-view'
import { isWorkspaceSessionRecord } from '../../shared/workspace-session/workspace-session-host-records'
import type {
  WorkspaceSessionPatch,
  WorkspaceSessionState
} from '../../shared/workspace-session/workspace-session-state-types'
import type { WORKSPACE_SESSION_FIELD_OWNERSHIP } from '../../shared/workspace-session/workspace-session-host-field-ownership'
import type { WrittenWorkspaceScope } from './loading-store/workspace-sessions/workspace-session-write-listeners'

/**
 * What a field's keys name for the projection. `workspace-claim`: partition-ownership key presence
 * (only key additions/removals change `partitionHoldsWorktree`, so in-place value updates stay no-ops).
 * `none`: no loaded workspace or route claim reads it. `whole`: only a whole reload places it.
 */
type KeyedBy = 'workspace' | 'workspace-claim' | 'row' | 'pane' | 'closed-tab' | 'none' | 'whole'

const KEYED_BY = {
  activeRepoId: 'none',
  activeWorkspaceKey: 'none',
  activeWorkspaceExecutionHostId: 'none',
  activeWorktreeId: 'none',
  activeTabId: 'none',
  markdownFrontmatterVisible: 'none',
  tabsByWorktree: 'workspace',
  terminalLayoutsByTabId: 'row',
  localOnlyScrollbackByTabId: 'none',
  activeWorktreeIdsOnShutdown: 'none',
  openFilesByWorktree: 'workspace',
  activeFileIdByWorktree: 'workspace-claim',
  browserTabsByWorktree: 'workspace',
  browserPagesByWorkspace: 'none',
  activeBrowserTabIdByWorktree: 'workspace-claim',
  clientHostedBrowserPagesByWorktree: 'workspace-claim',
  clientHostedBrowserCloseIntentsByEnvironment: 'none',
  pairedTerminalTabCloseIntentsByEnvironment: 'none',
  activeTabTypeByWorktree: 'workspace-claim',
  browserUrlHistory: 'none',
  workspaceDocHistory: 'none',
  activeTabIdByWorktree: 'workspace-claim',
  unifiedTabs: 'workspace',
  tabGroups: 'workspace',
  tabGroupLayouts: 'workspace',
  // The Loader files a workspace's unplaced browser tabs into its active group.
  activeGroupIdByWorktree: 'workspace',
  activeConnectionIdsAtShutdown: 'none',
  // Main recomputes it for every row, and the Loader reads it to fold rows.
  remoteSessionIdsByTabId: 'whole',
  desktopRelayOwnerByTabId: 'none',
  desktopRelayAdoptionVersion: 'none',
  lastVisitedAtByWorktreeId: 'workspace-claim',
  tabListChangedAtByWorktree: 'workspace-claim',
  defaultTerminalTabsAppliedByWorktreeId: 'workspace-claim',
  sleepingAgentSessionsByPaneKey: 'pane',
  terminalPtyIncarnationsByPaneKey: 'pane',
  terminalTopologyRevisionByRepoId: 'none',
  terminalSurfaceTombstonesByPaneKey: 'whole',
  closedTerminalTabTombstonesByTabId: 'closed-tab',
  closedTerminalPanesByPaneKey: 'none'
} as const satisfies Record<keyof WorkspaceSessionState, KeyedBy>

// Every field `partitionHoldsWorktree` inspects must report workspace additions/removals so scoped
// listeners cannot miss twin-repo route-claim changes.
type UnscopedWorktreeKeyedField = {
  [
    K in keyof WorkspaceSessionState
  ]-?: (typeof WORKSPACE_SESSION_FIELD_OWNERSHIP)[K] extends 'worktreeKeyed'
    ? (typeof KEYED_BY)[K] extends 'workspace' | 'workspace-claim'
      ? never
      : K
    : never
}[keyof WorkspaceSessionState]
const allWorktreeKeyedFieldsScoped: [UnscopedWorktreeKeyedField] extends [never] ? true : never =
  true
void allWorktreeKeyedFieldsScoped

const KEYED_BY_FIELD: Readonly<Record<string, KeyedBy>> = KEYED_BY

function keyedBy(field: string): KeyedBy {
  return Object.hasOwn(KEYED_BY_FIELD, field) ? KEYED_BY_FIELD[field]! : 'whole'
}

function recordOf(value: unknown, key: string): unknown {
  return isWorkspaceSessionRecord(value) ? value[key] : undefined
}

function hasOwnRecordKey(value: unknown, key: string): boolean {
  return isWorkspaceSessionRecord(value) && Object.hasOwn(value, key)
}

/** The keys a window reported changing in a field it sent as entries; null when it sent the field whole. */
function reportedKeys(
  entries: WorkspaceSessionEntriesPatch | undefined,
  field: string
): string[] | null {
  const changes = recordOf(entries?.entries, field)
  if (Object.hasOwn(isWorkspaceSessionRecord(entries?.fields) ? entries.fields : {}, field)) {
    return null
  }
  const set = recordOf(changes, 'set')
  const remove = recordOf(changes, 'remove')
  return isWorkspaceSessionRecord(set) &&
    Array.isArray(remove) &&
    remove.every((key) => typeof key === 'string')
    ? [...Object.keys(set), ...remove]
    : null
}

/** False when the key can only be placed by a whole reload. */
function addKey(
  written: { workspaces: Set<string>; refs: Set<string> },
  kind: Exclude<KeyedBy, 'workspace-claim'>,
  key: string,
  values: readonly unknown[]
): boolean {
  switch (kind) {
    case 'workspace':
      written.workspaces.add(key)
      return true
    case 'row':
      written.refs.add(rowShareRef(key))
      return true
    case 'pane': {
      const pane = parsePaneKey(key)
      if (pane) {
        written.refs.add(rowShareRef(pane.tabId))
      }
      return pane !== null
    }
    case 'closed-tab':
      for (const value of values) {
        const worktreeId = recordOf(value, 'worktreeId')
        if (typeof worktreeId === 'string') {
          written.refs.add(worktreeShareRef(worktreeId))
        }
      }
      return true
    case 'none':
      return true
    case 'whole':
      return false
  }
}

/**
 * `saved` is what main stores, `touched` the keys main's merge wrote to its layout fields, and `entries` the
 * window's changed keys when it sent only those. Undefined when only a whole reload is exact.
 */
export function windowWrittenWorkspaces(
  stored: WorkspaceSessionState,
  saved: WorkspaceSessionPatch,
  touched: TouchedSessionRecords,
  entries: WorkspaceSessionEntriesPatch | undefined
): WrittenWorkspaceScope | undefined {
  const written = { workspaces: new Set<string>(), refs: new Set<string>() }
  const storedFields: Readonly<Record<string, unknown>> = stored
  const savedFields: Readonly<Record<string, unknown>> = saved
  for (const field of Object.keys(saved)) {
    const kind = keyedBy(field)
    if (kind === 'none') {
      continue
    }
    if (kind === 'workspace-claim' && savedFields[field] === storedFields[field]) {
      continue
    }
    // A layout field is main's merge; any other is the window's own value, which only its reported keys bound.
    const keys = isLayoutField(field)
      ? touched.has(field)
        ? touched.get(field)!
        : []
      : reportedKeys(entries, field)
    if (keys === null) {
      return undefined
    }
    for (const key of keys) {
      if (kind === 'workspace-claim') {
        if (
          hasOwnRecordKey(storedFields[field], key) !== hasOwnRecordKey(savedFields[field], key)
        ) {
          written.workspaces.add(key)
        }
        continue
      }
      const values = [recordOf(savedFields[field], key), recordOf(storedFields[field], key)]
      if (!addKey(written, kind, key, values)) {
        return undefined
      }
    }
  }
  return written
}

function isEmptyOptionalRecord(value: unknown): boolean {
  return value === undefined || (isWorkspaceSessionRecord(value) && Object.keys(value).length === 0)
}

function collectRecordDiffKeys(
  prevRecord: Record<string, unknown> | undefined,
  nextRecord: Record<string, unknown> | undefined,
  checkValues: boolean
): string[] {
  const keys: string[] = []
  if (nextRecord) {
    for (const key of Object.keys(nextRecord)) {
      if (
        !prevRecord ||
        !Object.hasOwn(prevRecord, key) ||
        (checkValues && !structuralValuesEqual(prevRecord[key], nextRecord[key]))
      ) {
        keys.push(key)
      }
    }
  }
  if (prevRecord) {
    for (const key of Object.keys(prevRecord)) {
      if (!nextRecord || !Object.hasOwn(nextRecord, key)) {
        keys.push(key)
      }
    }
  }
  return keys
}

/**
 * Exact `windowWrittenWorkspaces` scope for a full window save (e.g. `stageWorkspaceSessionBeforeUnload`)
 * carrying no `entries` patch: layout fields come from `touched`, non-layout keyed fields are diffed
 * against `stored`, and any whole-partition field change falls back to `undefined` (unscoped).
 */
export function windowWrittenWorkspacesForFullSave(
  stored: WorkspaceSessionState,
  saved: WorkspaceSessionState,
  touched: TouchedSessionRecords
): WrittenWorkspaceScope | undefined {
  const written = { workspaces: new Set<string>(), refs: new Set<string>() }
  const storedFields: Readonly<Record<string, unknown>> = stored
  const savedFields: Readonly<Record<string, unknown>> = saved
  for (const field of new Set([...Object.keys(storedFields), ...Object.keys(savedFields)])) {
    const kind = keyedBy(field)
    if (kind === 'none') {
      continue
    }
    const prevValue = storedFields[field]
    const nextValue = savedFields[field]
    if (!isLayoutField(field) && prevValue === nextValue) {
      continue
    }
    if (!isLayoutField(field) && kind === 'whole') {
      if (
        !(isEmptyOptionalRecord(prevValue) && isEmptyOptionalRecord(nextValue)) &&
        !structuralValuesEqual(prevValue, nextValue)
      ) {
        return undefined
      }
      continue
    }
    let keys: Iterable<string> | null
    if (isLayoutField(field)) {
      keys = touched.has(field) ? touched.get(field)! : []
    } else {
      const prevRecord = isWorkspaceSessionRecord(prevValue) ? prevValue : undefined
      const nextRecord = isWorkspaceSessionRecord(nextValue) ? nextValue : undefined
      if ((prevValue !== undefined && !prevRecord) || (nextValue !== undefined && !nextRecord)) {
        return undefined
      }
      keys = collectRecordDiffKeys(prevRecord, nextRecord, kind !== 'workspace-claim')
    }
    if (keys === null) {
      return undefined
    }
    for (const key of keys) {
      if (kind === 'workspace-claim') {
        if (hasOwnRecordKey(prevValue, key) !== hasOwnRecordKey(nextValue, key)) {
          written.workspaces.add(key)
        }
        continue
      }
      if (!addKey(written, kind, key, [recordOf(nextValue, key), recordOf(prevValue, key)])) {
        return undefined
      }
    }
  }
  return written
}

/**
 * The workspaces, and refs naming more, whose records a window's entries patch changes, before main merges it.
 * Undefined when it sent a keyed field whole or a field only a whole load places.
 */
export function windowPatchScope(
  stored: WorkspaceSessionState,
  patch: WorkspaceSessionPatch,
  entries: WorkspaceSessionEntriesPatch | undefined
): WrittenWorkspaceScope | undefined {
  const written = { workspaces: new Set<string>(), refs: new Set<string>() }
  const storedFields: Readonly<Record<string, unknown>> = stored
  const patchFields: Readonly<Record<string, unknown>> = patch
  for (const field of Object.keys(patch)) {
    // Main's merge keeps a visited workspace's row owner, so a visit changes that workspace's saved rows.
    const kind = field === 'lastVisitedAtByWorktreeId' ? 'workspace' : keyedBy(field)
    if (kind === 'none') {
      continue
    }
    if (kind === 'workspace-claim' && patchFields[field] === storedFields[field]) {
      continue
    }
    const keys = reportedKeys(entries, field)
    if (keys === null) {
      return undefined
    }
    for (const key of keys) {
      if (kind === 'workspace-claim') {
        if (
          hasOwnRecordKey(storedFields[field], key) !== hasOwnRecordKey(patchFields[field], key)
        ) {
          written.workspaces.add(key)
        }
        continue
      }
      const values = [recordOf(patchFields[field], key), recordOf(storedFields[field], key)]
      if (!addKey(written, kind, key, values)) {
        return undefined
      }
    }
  }
  return written
}

/**
 * The workspaces, and refs naming more, changed by a top-level WorkspaceSessionPatch against `stored`.
 * Undefined when any changed field or key can only be placed by a whole reload.
 */
export function sessionPatchWrittenScope(
  stored: WorkspaceSessionState,
  patch: WorkspaceSessionPatch
): WrittenWorkspaceScope | undefined {
  const fields = Object.keys(patch)
  if (fields.length === 0) {
    return undefined
  }
  const written = { workspaces: new Set<string>(), refs: new Set<string>() }
  const storedFields: Readonly<Record<string, unknown>> = stored
  const patchFields: Readonly<Record<string, unknown>> = patch
  for (const field of fields) {
    const kind = keyedBy(field)
    if (kind === 'none') {
      continue
    }
    if (kind === 'whole') {
      return undefined
    }
    const prevValue = storedFields[field]
    const nextValue = patchFields[field]
    if (prevValue === nextValue) {
      continue
    }
    if (
      (prevValue !== undefined && !isWorkspaceSessionRecord(prevValue)) ||
      (nextValue !== undefined && !isWorkspaceSessionRecord(nextValue))
    ) {
      return undefined
    }
    const prevRec = prevValue ?? {}
    const nextRec = nextValue ?? {}
    for (const key of new Set([...Object.keys(prevRec), ...Object.keys(nextRec)])) {
      const before = prevRec[key]
      const after = nextRec[key]
      if (before === after) {
        continue
      }
      if (kind === 'workspace-claim') {
        if (Object.hasOwn(prevRec, key) !== Object.hasOwn(nextRec, key)) {
          written.workspaces.add(key)
        }
        continue
      }
      if (!addKey(written, kind, key, [after, before])) {
        return undefined
      }
    }
  }
  return written.refs.size > 0 ? written : { workspaces: written.workspaces }
}
