// WeakMap-backed teammate presence checks per immutable session record, plus changed-key fast-paths
// for `session:patch-entries` so steady-state switches stay O(1) instead of scanning every workspace.
import { isPersonWorkspaceKey } from '../../shared/workspace/identity/person-workspace-key'
import {
  isTeammateViewHostId,
  isTeammateViewOwner,
  isTeammateViewPtyId
} from '../../shared/workspace/identity/teammate-view-owner-name'
import { normalizeWorkspaceSessionKeyToWorkspaceId } from '../../shared/workspace/identity/workspace-scope'
import type {
  WorkspaceSessionEntriesPatch,
  WorkspaceSessionFieldEntryChanges
} from '../../shared/workspace-session/workspace-session-entries-patch'
import type { SessionEntryOwnerIndex } from '../../shared/workspace-session/workspace-session-entry-workspace'
import type { WorkspaceSessionFieldOwnership } from '../../shared/workspace-session/workspace-session-host-field-ownership'
import { isWorkspaceSessionRecord } from '../../shared/workspace-session/workspace-session-host-records'
import { parseOwnedEditorFileId } from '../../shared/workspace-session/workspace-session-pane-ownership'
import type { WorkspaceSessionState } from '../../shared/workspace-session/workspace-session-state-types'

type EntryMatcher = (key: string, entry: unknown) => boolean

const tabsPersonKeyCache = new WeakMap<object, boolean>()
const personRowsCache = new WeakMap<object, boolean>()
const tabsTeammatePtyCache = new WeakMap<object, boolean>()
const layoutsTeammatePtyCache = new WeakMap<object, boolean>()
const unifiedTabsTeammateHostCache = new WeakMap<object, boolean>()
const closeIntentOwnerCache = new WeakMap<object, boolean>()
const worktreeKeyedPersonCache = new WeakMap<object, boolean>()
const fileKeyedPersonCache = new WeakMap<object, boolean>()
const browserWorkspacePersonCache = new WeakMap<object, boolean>()
const recordWorktreePersonCache = new WeakMap<object, boolean>()

function isFieldEntryChanges(value: unknown): value is WorkspaceSessionFieldEntryChanges {
  return (
    isWorkspaceSessionRecord(value) &&
    isWorkspaceSessionRecord(value.set) &&
    Array.isArray(value.remove) &&
    value.remove.every((key) => typeof key === 'string')
  )
}

export function entryChangesForField(
  entries: WorkspaceSessionEntriesPatch | undefined,
  field: string
): WorkspaceSessionFieldEntryChanges | undefined {
  const map: Record<string, unknown> | undefined =
    entries && isWorkspaceSessionRecord(entries.entries) ? entries.entries : undefined
  const changes = map && Object.hasOwn(map, field) ? map[field] : undefined
  return isFieldEntryChanges(changes) ? changes : undefined
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return isWorkspaceSessionRecord(value) ? value : undefined
}

function hasMatchingEntry(
  cache: WeakMap<object, boolean>,
  record: Record<string, unknown> | undefined,
  matches: EntryMatcher,
  storedRecord?: Record<string, unknown>,
  entryChanges?: WorkspaceSessionFieldEntryChanges
): boolean {
  if (!record) {
    return false
  }
  const cached = cache.get(record)
  if (cached !== undefined) {
    return cached
  }
  // When `record` was built from `storedRecord` via `entryChanges`, removing keys cannot add a match.
  if (
    entryChanges &&
    record !== storedRecord &&
    (!storedRecord || !hasMatchingEntry(cache, storedRecord, matches))
  ) {
    let matched = false
    for (const key in entryChanges.set) {
      if (Object.hasOwn(entryChanges.set, key) && matches(key, entryChanges.set[key])) {
        matched = true
        break
      }
    }
    cache.set(record, matched)
    return matched
  }
  for (const key in record) {
    if (Object.hasOwn(record, key) && matches(key, record[key])) {
      cache.set(record, true)
      return true
    }
  }
  cache.set(record, false)
  return false
}

function sessionFieldMatches(
  cache: WeakMap<object, boolean>,
  field: keyof WorkspaceSessionState,
  save: Partial<WorkspaceSessionState>,
  stored: Partial<WorkspaceSessionState> | undefined,
  entries: WorkspaceSessionEntriesPatch | undefined,
  matches: EntryMatcher
): boolean {
  const storedRecord = asRecord(stored?.[field])
  return (
    hasMatchingEntry(cache, storedRecord, matches) ||
    hasMatchingEntry(
      cache,
      asRecord(save[field]),
      matches,
      storedRecord,
      entryChangesForField(entries, field)
    )
  )
}

const isPersonKey: EntryMatcher = (key) => isPersonWorkspaceKey(key)

const hasPersonRowEntry: EntryMatcher = (_key, entry) =>
  Array.isArray(entry) &&
  entry.some(
    (row) =>
      isWorkspaceSessionRecord(row) &&
      typeof row.worktreeId === 'string' &&
      isPersonWorkspaceKey(row.worktreeId)
  )

const hasTeammateViewTabPty: EntryMatcher = (_key, entry) =>
  Array.isArray(entry) &&
  entry.some(
    (tab) =>
      isWorkspaceSessionRecord(tab) &&
      typeof tab.ptyId === 'string' &&
      isTeammateViewPtyId(tab.ptyId)
  )

const hasTeammateViewLayoutPty: EntryMatcher = (_key, entry) =>
  isWorkspaceSessionRecord(entry) &&
  isWorkspaceSessionRecord(entry.ptyIdsByLeafId) &&
  Object.values(entry.ptyIdsByLeafId).some(
    (ptyId) => typeof ptyId === 'string' && isTeammateViewPtyId(ptyId)
  )

const hasTeammateViewUnifiedHost: EntryMatcher = (_key, entry) =>
  Array.isArray(entry) &&
  entry.some(
    (tab) =>
      isWorkspaceSessionRecord(tab) &&
      typeof tab.executionHostId === 'string' &&
      isTeammateViewHostId(tab.executionHostId)
  )

const isTeammateCloseIntentKey: EntryMatcher = (key) => isTeammateViewOwner(key)

const isWorktreeKeyedPerson: EntryMatcher = (key) =>
  isPersonWorkspaceKey(normalizeWorkspaceSessionKeyToWorkspaceId(key))

const isOwnedFileKeyPerson: EntryMatcher = (key) =>
  isPersonWorkspaceKey(parseOwnedEditorFileId(key)?.worktreeId)

const hasRecordWorktreePerson: EntryMatcher = (_key, entry) =>
  isWorkspaceSessionRecord(entry) &&
  typeof entry.worktreeId === 'string' &&
  isPersonWorkspaceKey(entry.worktreeId)

const hasBrowserWorkspacePerson: EntryMatcher = (_key, entry) =>
  Array.isArray(entry) && hasRecordWorktreePerson('', entry[0])

export function hasAnyPersonTabs(
  save: Partial<WorkspaceSessionState>,
  stored: Partial<WorkspaceSessionState> | undefined,
  entries?: WorkspaceSessionEntriesPatch
): boolean {
  return (
    sessionFieldMatches(tabsPersonKeyCache, 'tabsByWorktree', save, stored, entries, isPersonKey) ||
    sessionFieldMatches(personRowsCache, 'unifiedTabs', save, stored, entries, hasPersonRowEntry)
  )
}

export function hasAnyPersonFiles(
  save: Partial<WorkspaceSessionState>,
  stored: Partial<WorkspaceSessionState> | undefined,
  entries?: WorkspaceSessionEntriesPatch
): boolean {
  return sessionFieldMatches(
    personRowsCache,
    'openFilesByWorktree',
    save,
    stored,
    entries,
    hasPersonRowEntry
  )
}

/** True only when `stored` or `save` holds at least one teammate-view PTY or execution host id. */
export function hasAnyTeammateViewTabSource(
  save: Partial<WorkspaceSessionState>,
  stored: Partial<WorkspaceSessionState> | undefined,
  entries?: WorkspaceSessionEntriesPatch
): boolean {
  return (
    sessionFieldMatches(
      tabsTeammatePtyCache,
      'tabsByWorktree',
      save,
      stored,
      entries,
      hasTeammateViewTabPty
    ) ||
    sessionFieldMatches(
      layoutsTeammatePtyCache,
      'terminalLayoutsByTabId',
      save,
      stored,
      entries,
      hasTeammateViewLayoutPty
    ) ||
    sessionFieldMatches(
      unifiedTabsTeammateHostCache,
      'unifiedTabs',
      save,
      stored,
      entries,
      hasTeammateViewUnifiedHost
    )
  )
}

const OWNERSHIP_CLEAN_CHECK: Partial<
  Record<WorkspaceSessionFieldOwnership, { cache: WeakMap<object, boolean>; matches: EntryMatcher }>
> = {
  worktreeKeyed: { cache: worktreeKeyedPersonCache, matches: isWorktreeKeyedPerson },
  fileKeyed: { cache: fileKeyedPersonCache, matches: isOwnedFileKeyPerson },
  browserWorkspaceKeyed: { cache: browserWorkspacePersonCache, matches: hasBrowserWorkspacePerson },
  sleepingAgentKeyed: { cache: recordWorktreePersonCache, matches: hasRecordWorktreePerson },
  surfaceTombstoneKeyed: { cache: recordWorktreePersonCache, matches: hasRecordWorktreePerson }
}

/** True when a field is guaranteed to hold no teammate entries and can skip `withoutKeys`. */
export function isFieldGuaranteedCleanOfTeammates(
  field: string,
  ownership: WorkspaceSessionFieldOwnership,
  value: unknown,
  saveFields: Record<string, unknown>,
  storedFields: Record<string, unknown> | undefined,
  entries: WorkspaceSessionEntriesPatch | undefined,
  index: SessionEntryOwnerIndex
): boolean {
  if (
    (ownership === 'tabKeyed' || ownership === 'paneKeyed') &&
    index.worktreeIdByTabId.size === 0
  ) {
    return true
  }
  if (ownership === 'fileKeyed' && index.worktreeIdByFileId.size > 0) {
    return false
  }
  const check = OWNERSHIP_CLEAN_CHECK[ownership]
  if (!check) {
    return false
  }
  const fieldChanges =
    value === saveFields[field] ? entryChangesForField(entries, field) : undefined
  return !hasMatchingEntry(
    check.cache,
    asRecord(value),
    check.matches,
    asRecord(storedFields?.[field]),
    fieldChanges
  )
}

export function closeIntentHasTeammateOwner(
  record: unknown,
  storedRecord?: unknown,
  entryChanges?: WorkspaceSessionFieldEntryChanges
): boolean {
  return hasMatchingEntry(
    closeIntentOwnerCache,
    asRecord(record),
    isTeammateCloseIntentKey,
    asRecord(storedRecord),
    entryChanges
  )
}
