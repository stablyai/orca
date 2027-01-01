// Copy-on-write workspace session owner removal preserving untouched workspace object references.

import type { WorkspaceSessionState } from '#shared/workspace-session/workspace-session-state-types'
import {
  getWorktreeIdFromHostIdentity,
  isWorktreeHostIdentity
} from '#shared/worktree/host-qualified-identity'
import { getRepoIdFromWorktreeId } from '#shared/worktree/id'
import { worktreeWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { sessionFieldsRemovedWithWorkspace } from '../../orca-profiles/project-transfer/profile-project-session-field-disposition'
import { markdownFileIdCandidates } from '../../orca-profiles/project-transfer/profile-session-markdown-transfer'
import type { WorkspaceSessionOwnerRemovalOptions } from './session-owner-fields'
import { asPlainRecord, isPlainRecord } from '#shared/validation/plain-record'

const OWNER_KEYED_FIELDS = sessionFieldsRemovedWithWorkspace('ownerKey')
const OWNER_TAB_KEYED_FIELDS = sessionFieldsRemovedWithWorkspace('ownerTabKey')
const OWNER_PANE_KEYED_FIELDS = sessionFieldsRemovedWithWorkspace('ownerPaneKey')
const OWNER_ROW_FIELDS = sessionFieldsRemovedWithWorkspace('ownerRow')

function sessionRowWorktreeId(row: unknown): string | null {
  if (!isPlainRecord(row)) {
    return null
  }
  return typeof row.worktreeId === 'string' && row.worktreeId.length > 0 ? row.worktreeId : null
}

/** Copies the session, and each of its maps, only when something in it changes. */
class SessionDraft {
  private readonly copiedMaps = new Set<keyof WorkspaceSessionState>()
  private copy: WorkspaceSessionState | null = null

  constructor(private readonly original: WorkspaceSessionState) {}

  get session(): WorkspaceSessionState {
    return this.copy ?? this.original
  }

  set<K extends keyof WorkspaceSessionState>(field: K, value: WorkspaceSessionState[K]): void {
    this.writableSession()[field] = value
  }

  setKey(field: keyof WorkspaceSessionState, key: string, value: unknown): void {
    this.writableMap(field)[key] = value
  }

  deleteKey(field: keyof WorkspaceSessionState, key: string): void {
    const map = this.session[field]
    if (isPlainRecord(map) && Object.hasOwn(map, key)) {
      delete this.writableMap(field)[key]
    }
  }

  private writableSession(): WorkspaceSessionState {
    return (this.copy ??= { ...this.original })
  }

  private writableMap(field: keyof WorkspaceSessionState): Record<string, unknown> {
    const current: unknown = this.session[field]
    if (this.copiedMaps.has(field) && isPlainRecord(current)) {
      return current
    }
    const map: Record<string, unknown> = { ...(typeof current === 'object' ? current : null) }
    Reflect.set(this.writableSession(), field, map)
    this.copiedMaps.add(field)
    return map
  }
}

function terminalTabIdsOf(session: WorkspaceSessionState, ownerKey: string): Set<string> {
  const tabIds = new Set((session.tabsByWorktree?.[ownerKey] ?? []).map((tab) => tab.id))
  for (const tab of session.unifiedTabs?.[ownerKey] ?? []) {
    if (tab.contentType === 'terminal') {
      tabIds.add(tab.entityId)
      tabIds.add(tab.id)
    }
  }
  return tabIds
}

function removeOwnerEntries(
  draft: SessionDraft,
  ownerKey: string,
  tabIds: ReadonlySet<string>
): void {
  const browserWorkspaces = draft.session.browserTabsByWorktree?.[ownerKey] ?? []
  for (const field of ['tabsByWorktree', 'browserTabsByWorktree', ...OWNER_KEYED_FIELDS] as const) {
    draft.deleteKey(field, ownerKey)
  }
  for (const field of OWNER_TAB_KEYED_FIELDS) {
    for (const tabId of tabIds) {
      draft.deleteKey(field, tabId)
    }
  }
  for (const workspace of browserWorkspaces) {
    draft.deleteKey('browserPagesByWorkspace', workspace.id)
  }
}

function advanceTopologyRevision(draft: SessionDraft, ownerKey: string): void {
  const repoId = getRepoIdFromWorktreeId(ownerKey)
  const revision = draft.session.terminalTopologyRevisionByRepoId?.[repoId] ?? 0
  draft.setKey('terminalTopologyRevisionByRepoId', repoId, revision + 1)
}

function clearRemovedSelection(
  draft: SessionDraft,
  ownerKeys: ReadonlySet<string>,
  tabIds: ReadonlySet<string>
): void {
  const { activeTabId, activeWorkspaceKey, activeWorktreeId } = draft.session
  if (activeTabId !== null && tabIds.has(activeTabId)) {
    draft.set('activeTabId', null)
  }
  if (activeWorktreeId !== null && ownerKeys.has(activeWorktreeId)) {
    draft.set('activeWorktreeId', null)
  }
  for (const ownerKey of ownerKeys) {
    if (activeWorkspaceKey === ownerKey || activeWorkspaceKey === worktreeWorkspaceKey(ownerKey)) {
      draft.set('activeWorkspaceKey', null)
    }
  }
}

function removePaneEntries(draft: SessionDraft, tabIds: ReadonlySet<string>): void {
  if (tabIds.size === 0) {
    return
  }
  for (const field of OWNER_PANE_KEYED_FIELDS) {
    for (const paneKey of Object.keys(asPlainRecord(draft.session[field]) ?? {})) {
      const separator = paneKey.lastIndexOf(':')
      if (separator > 0 && tabIds.has(paneKey.slice(0, separator))) {
        draft.deleteKey(field, paneKey)
      }
    }
  }
}

function removeRowEntries(draft: SessionDraft, ownerKeys: ReadonlySet<string>): void {
  for (const field of OWNER_ROW_FIELDS) {
    for (const [key, row] of Object.entries(asPlainRecord(draft.session[field]) ?? {})) {
      const worktreeId = sessionRowWorktreeId(row)
      if (worktreeId && ownerKeys.has(worktreeId)) {
        draft.deleteKey(field, key)
      }
    }
  }
}

function markdownFileIdsOf(session: WorkspaceSessionState, ownerKey: string): string[] {
  return (session.openFilesByWorktree?.[ownerKey] ?? []).flatMap((file) => [
    ...markdownFileIdCandidates(file.filePath, ownerKey, file.runtimeEnvironmentId)
  ])
}

/** Run after the owners' files are gone from `draft`: a file that is still open elsewhere keeps its setting. */
function removeFrontmatterVisibility(
  draft: SessionDraft,
  original: WorkspaceSessionState,
  ownerKeys: ReadonlySet<string>
): void {
  const visibleByFileId = original.markdownFrontmatterVisible
  if (!visibleByFileId) {
    return
  }
  const candidateIds = new Set(
    [...ownerKeys]
      .flatMap((ownerKey) => markdownFileIdsOf(original, ownerKey))
      .filter((id) => Object.hasOwn(visibleByFileId, id))
  )
  for (const ownerKey of Object.keys(draft.session.openFilesByWorktree ?? {})) {
    if (candidateIds.size === 0) {
      return
    }
    for (const id of markdownFileIdsOf(draft.session, ownerKey)) {
      candidateIds.delete(id)
    }
  }
  for (const id of candidateIds) {
    draft.deleteKey('markdownFrontmatterVisible', id)
  }
}

function removeLastVisits(draft: SessionDraft, ownerKeys: ReadonlySet<string>): void {
  for (const key of Object.keys(draft.session.lastVisitedAtByWorktreeId ?? {})) {
    const worktreeId = isWorktreeHostIdentity(key) ? getWorktreeIdFromHostIdentity(key) : key
    if (ownerKeys.has(key) || ownerKeys.has(worktreeId)) {
      draft.deleteKey('lastVisitedAtByWorktreeId', key)
    }
  }
}

function removeFromShutdownList(draft: SessionDraft, ownerKeys: ReadonlySet<string>): void {
  const worktreeIds = draft.session.activeWorktreeIdsOnShutdown
  if (worktreeIds?.some((worktreeId) => ownerKeys.has(worktreeId))) {
    draft.set(
      'activeWorktreeIdsOnShutdown',
      worktreeIds.filter((worktreeId) => !ownerKeys.has(worktreeId))
    )
  }
}

/** Copy-on-write owner removal: shallow-copies only maps that actually change, preserving untouched workspace references. */
export function removeWorkspaceSessionOwnersStructurally(
  session: WorkspaceSessionState,
  ownerKeys: ReadonlySet<string>,
  { advanceTerminalTopologyRevision: shouldAdvance }: WorkspaceSessionOwnerRemovalOptions = {}
): WorkspaceSessionState {
  const draft = new SessionDraft(session)
  const removedTabIds = new Set<string>()
  for (const ownerKey of ownerKeys) {
    const tabIds = terminalTabIdsOf(session, ownerKey)
    tabIds.forEach((tabId) => removedTabIds.add(tabId))
    removeOwnerEntries(draft, ownerKey, tabIds)
    if (typeof shouldAdvance === 'function' ? shouldAdvance(ownerKey) : shouldAdvance) {
      advanceTopologyRevision(draft, ownerKey)
    }
  }
  clearRemovedSelection(draft, ownerKeys, removedTabIds)
  removePaneEntries(draft, removedTabIds)
  removeRowEntries(draft, ownerKeys)
  removeFrontmatterVisibility(draft, session, ownerKeys)
  removeLastVisits(draft, ownerKeys)
  removeFromShutdownList(draft, ownerKeys)
  return draft.session
}
