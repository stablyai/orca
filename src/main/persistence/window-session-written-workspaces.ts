// The workspaces a window save changes in a main-owned layout. Its layout fields are main's own merge, which already names the keys it wrote; of the window's other fields only one is read per workspace.

import { structuralValuesEqual } from '../../shared/collections/structural-value-equality'
import type { TouchedSessionRecords } from '../../shared/workspace-layout/persistence/workspace-layout-record-patch'
import type { WorkspaceSessionEntriesPatch } from '../../shared/workspace-session/workspace-session-entries-patch'
import { isWorkspaceSessionRecord } from '../../shared/workspace-session/workspace-session-host-records'
import type {
  WorkspaceSessionPatch,
  WorkspaceSessionState
} from '../../shared/workspace-session/workspace-session-state-types'
import { isLayoutSessionField } from '../../shared/workspace-layout/persistence/workspace-layout-beside'
import type { WrittenWorkspaceScope } from './loading-store/workspace-sessions/workspace-session-write-listeners'
import {
  addKey,
  hasExactWorktreeClaim,
  hasOwnRecordKey,
  keyedBy,
  recordOf,
  type KeyedBy
} from './window-session-written-fields'

export { addKey, keyedBy }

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

function recordFieldKeys(args: {
  written: { workspaces: Set<string>; refs: Set<string> }
  field: string
  kind: KeyedBy
  storedFields: Readonly<Record<string, unknown>>
  nextFields: Readonly<Record<string, unknown>>
  nextIsPatch: boolean
  touched: TouchedSessionRecords
  entries?: WorkspaceSessionEntriesPatch
}): boolean {
  const { written, field, kind, storedFields, nextFields, nextIsPatch, touched, entries } = args
  if (kind === 'none') {
    return true
  }
  const prevValue = storedFields[field]
  const nextValue = nextFields[field]
  if (!isLayoutSessionField(field) && prevValue === nextValue) {
    return true
  }
  let keys: Iterable<string>
  if (isLayoutSessionField(field)) {
    keys = touched.has(field) ? touched.get(field)! : []
  } else {
    const reported = entries ? reportedKeys(entries, field) : null
    if (reported !== null) {
      keys = reported
    } else if (kind === 'whole') {
      return (
        (isEmptyOptionalRecord(prevValue) && isEmptyOptionalRecord(nextValue)) ||
        structuralValuesEqual(prevValue, nextValue)
      )
    } else {
      const prevRecord = isWorkspaceSessionRecord(prevValue) ? prevValue : undefined
      const nextRecord = isWorkspaceSessionRecord(nextValue) ? nextValue : undefined
      if ((prevValue !== undefined && !prevRecord) || (nextValue !== undefined && !nextRecord)) {
        return false
      }
      keys = collectRecordDiffKeys(prevRecord, nextRecord, kind !== 'workspace-claim')
    }
  }
  for (const key of keys) {
    if (kind === 'workspace-claim') {
      const claimChanged =
        hasOwnRecordKey(prevValue, key) !== hasOwnRecordKey(nextValue, key) &&
        hasExactWorktreeClaim(storedFields, null, key) !==
          (nextIsPatch
            ? hasExactWorktreeClaim(storedFields, nextFields, key)
            : hasExactWorktreeClaim(nextFields, null, key))
      if (claimChanged) {
        written.workspaces.add(key)
      }
      continue
    }
    if (!addKey(written, kind, key, [recordOf(nextValue, key), recordOf(prevValue, key)])) {
      return false
    }
  }
  return true
}

/**
 * Changed layout-field keys for a pass-through `runtime:*` partition save or patch; null when a
 * whole-partition layout field (e.g. legacy surface tombstones) changed and only a whole load is exact.
 */
export function runtimePassThroughTouched(
  stored: WorkspaceSessionState,
  next: WorkspaceSessionPatch,
  entries?: WorkspaceSessionEntriesPatch,
  isFullSave = false
): TouchedSessionRecords | null {
  const touched: TouchedSessionRecords = new Map()
  const storedFields: Readonly<Record<string, unknown>> = stored
  const nextFields: Readonly<Record<string, unknown>> = next
  const fieldNames = isFullSave
    ? new Set([...Object.keys(storedFields), ...Object.keys(nextFields)])
    : Object.keys(nextFields)
  for (const field of fieldNames) {
    if (!isLayoutSessionField(field)) {
      continue
    }
    const kind = keyedBy(field)
    if (kind === 'none') {
      continue
    }
    const prevValue = storedFields[field]
    const nextValue = nextFields[field]
    if (prevValue === nextValue) {
      continue
    }
    const reported = entries ? reportedKeys(entries, field) : null
    if (reported !== null) {
      if (kind === 'whole') {
        if (reported.length === 0) {
          continue
        }
        return null
      }
      if (reported.length > 0) {
        touched.set(field, new Set(reported))
      }
      continue
    }
    if (kind === 'whole') {
      if (
        (isEmptyOptionalRecord(prevValue) && isEmptyOptionalRecord(nextValue)) ||
        structuralValuesEqual(prevValue, nextValue)
      ) {
        continue
      }
      return null
    }
    const prevRecord = isWorkspaceSessionRecord(prevValue) ? prevValue : undefined
    const nextRecord = isWorkspaceSessionRecord(nextValue) ? nextValue : undefined
    if ((prevValue !== undefined && !prevRecord) || (nextValue !== undefined && !nextRecord)) {
      return null
    }
    const keys = collectRecordDiffKeys(prevRecord, nextRecord, kind !== 'workspace-claim')
    if (keys.length > 0) {
      touched.set(field, new Set(keys))
    }
  }
  return touched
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
    if (
      !recordFieldKeys({
        written,
        field,
        kind: keyedBy(field),
        storedFields,
        nextFields: savedFields,
        nextIsPatch: true,
        touched,
        entries
      })
    ) {
      return undefined
    }
  }
  return written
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
    if (
      !recordFieldKeys({
        written,
        field,
        kind: keyedBy(field),
        storedFields,
        nextFields: savedFields,
        nextIsPatch: false,
        touched
      })
    ) {
      return undefined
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
          hasOwnRecordKey(storedFields[field], key) !== hasOwnRecordKey(patchFields[field], key) &&
          hasExactWorktreeClaim(storedFields, null, key) !==
            hasExactWorktreeClaim(storedFields, patchFields, key)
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
