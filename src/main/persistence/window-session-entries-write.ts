// Scoped O(touched keys) teammate-view filtering for session:patch-entries, falling back to withoutTeammateWorkspaces when any teammate entry is present.

import { isPersonWorkspaceKey } from '../../shared/workspace/identity/person-workspace-key'
import {
  isTeammateViewHostId,
  isTeammateViewOwner,
  isTeammateViewPtyId
} from '../../shared/workspace/identity/teammate-view-owner-name'
import { normalizeWorkspaceSessionKeyToWorkspaceId } from '../../shared/workspace/identity/workspace-scope'
import {
  WORKSPACE_SESSION_FIELD_OWNERSHIP,
  type WorkspaceSessionFieldOwnership
} from '../../shared/workspace-session/workspace-session-host-field-ownership'
import { isWorkspaceSessionRecord } from '../../shared/workspace-session/workspace-session-host-records'
import { parseOwnedEditorFileId } from '../../shared/workspace-session/workspace-session-pane-ownership'
import {
  collectTeammateViewTabIds,
  hasTeammateViewFocus
} from '../../shared/workspace-session/strip-teammate-view-session-entries'
import { markTeammateViewTabMapClean } from '../../shared/workspace-session/teammate-view-tab-leak-cache'
import {
  applyWorkspaceSessionEntriesPatch,
  type WorkspaceSessionEntriesPatch
} from '../../shared/workspace-session/workspace-session-entries-patch'
import type {
  WorkspaceSessionPatch,
  WorkspaceSessionState
} from '../../shared/workspace-session/workspace-session-state-types'
import { refusesWindowWrites, withoutTeammateWorkspaces } from './window-session-write'

const CLOSE_INTENT_FIELD_SET = new Set<string>([
  'clientHostedBrowserCloseIntentsByEnvironment',
  'pairedTerminalTabCloseIntentsByEnvironment'
])

const OWNERSHIP_BY_FIELD = new Map(Object.entries(WORKSPACE_SESSION_FIELD_OWNERSHIP))
const cleanRecordFieldsByMap = new WeakMap<object, Set<string>>()

function isMapMarkedCleanForField(map: object, field: string): boolean {
  return cleanRecordFieldsByMap.get(map)?.has(field) ?? false
}

function markMapCleanForField(map: object, field: string): void {
  let fields = cleanRecordFieldsByMap.get(map)
  if (!fields) {
    fields = new Set()
    cleanRecordFieldsByMap.set(map, fields)
  }
  fields.add(field)
  if (field === 'tabsByWorktree' || field === 'terminalLayoutsByTabId' || field === 'unifiedTabs') {
    markTeammateViewTabMapClean(field, map)
  }
}

function entryHasTeammateView(
  field: string,
  ownership: WorkspaceSessionFieldOwnership | undefined,
  key: string,
  entry: unknown
): boolean {
  if (CLOSE_INTENT_FIELD_SET.has(field)) {
    return isTeammateViewOwner(key)
  }
  if (field === 'tabsByWorktree' && Array.isArray(entry)) {
    for (const tab of entry) {
      if (
        isWorkspaceSessionRecord(tab) &&
        typeof tab.ptyId === 'string' &&
        isTeammateViewPtyId(tab.ptyId)
      ) {
        return true
      }
    }
  } else if (field === 'terminalLayoutsByTabId') {
    if (isWorkspaceSessionRecord(entry)) {
      const ptyIds = entry.ptyIdsByLeafId
      if (isWorkspaceSessionRecord(ptyIds)) {
        for (const ptyId of Object.values(ptyIds)) {
          if (typeof ptyId === 'string' && isTeammateViewPtyId(ptyId)) {
            return true
          }
        }
      }
    }
  } else if (field === 'unifiedTabs' && Array.isArray(entry)) {
    for (const tab of entry) {
      if (
        isWorkspaceSessionRecord(tab) &&
        typeof tab.executionHostId === 'string' &&
        isTeammateViewHostId(tab.executionHostId)
      ) {
        return true
      }
    }
  }
  switch (ownership) {
    case 'worktreeKeyed':
    case 'worktreeArray':
      return isPersonWorkspaceKey(normalizeWorkspaceSessionKeyToWorkspaceId(key))
    case 'fileKeyed':
      return isPersonWorkspaceKey(parseOwnedEditorFileId(key)?.worktreeId)
    case 'browserWorkspaceKeyed':
      return (
        Array.isArray(entry) &&
        isWorkspaceSessionRecord(entry[0]) &&
        typeof entry[0].worktreeId === 'string' &&
        isPersonWorkspaceKey(entry[0].worktreeId)
      )
    case 'sleepingAgentKeyed':
    case 'surfaceTombstoneKeyed':
      return (
        isWorkspaceSessionRecord(entry) &&
        typeof entry.worktreeId === 'string' &&
        isPersonWorkspaceKey(entry.worktreeId)
      )
    case 'global':
    case 'hostPrivate':
    case 'paneKeyed':
    case 'tabKeyed':
    case undefined:
      return false
  }
}

function isStoredRecordClean(
  field: string,
  value: unknown,
  stored: WorkspaceSessionState
): boolean {
  if (!isWorkspaceSessionRecord(value)) {
    return true
  }
  if (isMapMarkedCleanForField(value, field)) {
    return true
  }
  const ownership = OWNERSHIP_BY_FIELD.get(field)
  if (ownership === 'tabKeyed' || ownership === 'paneKeyed') {
    if (
      !isStoredRecordClean('tabsByWorktree', stored.tabsByWorktree, stored) ||
      !isStoredRecordClean('unifiedTabs', stored.unifiedTabs, stored)
    ) {
      return false
    }
    if (field === 'terminalLayoutsByTabId') {
      for (const layout of Object.values(value)) {
        if (isWorkspaceSessionRecord(layout) && isWorkspaceSessionRecord(layout.ptyIdsByLeafId)) {
          for (const ptyId of Object.values(layout.ptyIdsByLeafId)) {
            if (typeof ptyId === 'string' && isTeammateViewPtyId(ptyId)) {
              return false
            }
          }
        }
      }
    }
    markMapCleanForField(value, field)
    return true
  }
  if (ownership === 'fileKeyed') {
    if (!isStoredRecordClean('openFilesByWorktree', stored.openFilesByWorktree, stored)) {
      return false
    }
    for (const key of Object.keys(value)) {
      if (isPersonWorkspaceKey(parseOwnedEditorFileId(key)?.worktreeId)) {
        return false
      }
    }
    markMapCleanForField(value, field)
    return true
  }
  for (const [key, entry] of Object.entries(value)) {
    if (entryHasTeammateView(field, ownership, key, entry)) {
      return false
    }
  }
  markMapCleanForField(value, field)
  return true
}

function entriesPatchIsClean(
  patch: WorkspaceSessionEntriesPatch,
  stored: WorkspaceSessionState
): boolean {
  if (collectTeammateViewTabIds(undefined, stored).size > 0) {
    return false
  }
  const fields = isWorkspaceSessionRecord(patch?.fields) ? patch.fields : {}
  if (hasTeammateViewFocus(fields)) {
    return false
  }
  if (
    typeof fields.activeTabId === 'string' &&
    (!isStoredRecordClean('tabsByWorktree', stored.tabsByWorktree, stored) ||
      !isStoredRecordClean('unifiedTabs', stored.unifiedTabs, stored))
  ) {
    return false
  }
  if (
    fields.workspaceDocHistory?.some((entry) => isPersonWorkspaceKey(entry.docLocation.worktreeId))
  ) {
    return false
  }
  for (const [field, value] of Object.entries(fields)) {
    const ownership = OWNERSHIP_BY_FIELD.get(field)
    if (CLOSE_INTENT_FIELD_SET.has(field)) {
      if (isWorkspaceSessionRecord(value) && Object.keys(value).some(isTeammateViewOwner)) {
        return false
      }
      continue
    }
    if (ownership === undefined || ownership === 'global' || ownership === 'hostPrivate') {
      continue
    }
    if (ownership === 'worktreeArray') {
      if (
        Array.isArray(value) &&
        value.some((id) =>
          isPersonWorkspaceKey(normalizeWorkspaceSessionKeyToWorkspaceId(String(id)))
        )
      ) {
        return false
      }
      continue
    }
    if (isWorkspaceSessionRecord(value)) {
      if (!isStoredRecordClean(field, value, stored)) {
        return false
      }
    }
  }
  const storedFields: Record<string, unknown> = stored
  const entries = isWorkspaceSessionRecord(patch?.entries) ? patch.entries : {}
  for (const [field, changes] of Object.entries(entries)) {
    if (
      !isWorkspaceSessionRecord(changes) ||
      !isWorkspaceSessionRecord(changes.set) ||
      !Array.isArray(changes.remove) ||
      !changes.remove.every((key) => typeof key === 'string')
    ) {
      continue
    }
    const ownership = OWNERSHIP_BY_FIELD.get(field)
    if (
      (ownership === 'tabKeyed' || ownership === 'paneKeyed') &&
      (!isStoredRecordClean('tabsByWorktree', stored.tabsByWorktree, stored) ||
        !isStoredRecordClean('unifiedTabs', stored.unifiedTabs, stored))
    ) {
      return false
    }
    if (
      ownership === 'fileKeyed' &&
      !isStoredRecordClean('openFilesByWorktree', stored.openFilesByWorktree, stored)
    ) {
      return false
    }
    if (!isStoredRecordClean(field, storedFields[field], stored)) {
      return false
    }
    for (const [key, entry] of Object.entries(changes.set)) {
      if (entryHasTeammateView(field, ownership, key, entry)) {
        return false
      }
    }
  }
  return true
}

/** Fast-path `session:patch-entries` teammate filtering in O(touched keys) when stored & patch are clean. */
export function windowSessionEntriesWrite(
  hostId: string | null | undefined,
  entriesPatch: WorkspaceSessionEntriesPatch,
  stored: WorkspaceSessionState
): { patch: WorkspaceSessionPatch; stripped: boolean } | null {
  if (refusesWindowWrites(hostId)) {
    return null
  }
  if (entriesPatchIsClean(entriesPatch, stored)) {
    const whole = applyWorkspaceSessionEntriesPatch(stored, entriesPatch)
    const wholeFields: Record<string, unknown> = whole
    const entries = isWorkspaceSessionRecord(entriesPatch?.entries) ? entriesPatch.entries : {}
    for (const field of Object.keys(entries)) {
      const nextMap = wholeFields[field]
      if (isWorkspaceSessionRecord(nextMap)) {
        markMapCleanForField(nextMap, field)
      }
    }
    return { patch: whole, stripped: false }
  }
  const applied = applyWorkspaceSessionEntriesPatch(stored, entriesPatch)
  const stripped = withoutTeammateWorkspaces(applied, stored)
  return { patch: stripped, stripped: stripped !== applied }
}

export function resolveWindowPatchOwn(
  hostId: string | null | undefined,
  stored: WorkspaceSessionState | null,
  toPatch: (stored: WorkspaceSessionState) => WorkspaceSessionPatch,
  entries: WorkspaceSessionEntriesPatch | undefined,
  windowSessionWriteFn: (
    hostId: string | null | undefined,
    save: WorkspaceSessionPatch,
    stored: WorkspaceSessionState
  ) => WorkspaceSessionPatch | null
): { own: WorkspaceSessionPatch | null; entriesUnstripped: boolean } {
  if (!stored) {
    return { own: null, entriesUnstripped: false }
  }
  if (entries) {
    const res = windowSessionEntriesWrite(hostId, entries, stored)
    return { own: res?.patch ?? null, entriesUnstripped: res !== null && !res.stripped }
  }
  return { own: windowSessionWriteFn(hostId, toPatch(stored), stored), entriesUnstripped: false }
}
