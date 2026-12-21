// Copy-on-write workspace session owner removal preserving untouched workspace object references.

import type { WorkspaceSessionState } from '../../../shared/workspace-session/workspace-session-state-types'
import {
  getWorktreeIdFromHostIdentity,
  isWorktreeHostIdentity
} from '../../../shared/worktree/host-qualified-identity'
import { getRepoIdFromWorktreeId } from '../../../shared/worktree/id'
import { worktreeWorkspaceKey } from '../../../shared/workspace/identity/workspace-scope'
import { sessionFieldsRemovedWithWorkspace } from '../../orca-profiles/project-transfer/profile-project-session-field-disposition'
import { markdownFileIdCandidates } from '../../orca-profiles/project-transfer/profile-session-markdown-transfer'
import type {
  RemovedOwnerFileIds,
  WorkspaceSessionOwnerRemovalOptions
} from './session-owner-fields'

const OWNER_KEYED_FIELDS = sessionFieldsRemovedWithWorkspace('ownerKey')
const OWNER_TAB_KEYED_FIELDS = sessionFieldsRemovedWithWorkspace('ownerTabKey')
const OWNER_PANE_KEYED_FIELDS = sessionFieldsRemovedWithWorkspace('ownerPaneKey')
const OWNER_ROW_FIELDS = sessionFieldsRemovedWithWorkspace('ownerRow')

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function sessionRowWorktreeId(row: unknown): string | null {
  if (!isPlainRecord(row)) {
    return null
  }
  return typeof row.worktreeId === 'string' && row.worktreeId.length > 0 ? row.worktreeId : null
}

/** Copy-on-write owner removal: shallow-copies only maps that actually lose a key, preserving untouched workspace references. */
export function removeWorkspaceSessionOwnersStructurally(
  session: WorkspaceSessionState,
  ownerKeys: ReadonlySet<string>,
  options: WorkspaceSessionOwnerRemovalOptions = {}
): WorkspaceSessionState {
  let next: WorkspaceSessionState | null = null
  const clonedMaps = new Set<string>()
  const draft = (): WorkspaceSessionState => (next ??= { ...session })
  const readField = <K extends keyof WorkspaceSessionState>(field: K): WorkspaceSessionState[K] =>
    (next ?? session)[field]
  const deleteMapKey = (field: keyof WorkspaceSessionState, key: string): void => {
    const current = readField(field)
    if (!isPlainRecord(current) || !Object.hasOwn(current, key)) {
      return
    }
    let map = current
    if (!clonedMaps.has(field)) {
      map = { ...current }
      Reflect.set(draft(), field, map)
      clonedMaps.add(field)
    }
    delete map[key]
  }
  const removedTabIds = new Set<string>()
  const removedFileIds: RemovedOwnerFileIds = new Set()
  const activeTabIdBefore = session.activeTabId
  let clearActiveTabId = false
  let clearActiveWorkspaceKey = false
  let clearActiveWorktreeId = false

  for (const ownerKey of ownerKeys) {
    const ownerTabIds = new Set((session.tabsByWorktree?.[ownerKey] ?? []).map((tab) => tab.id))
    for (const tab of session.unifiedTabs?.[ownerKey] ?? []) {
      if (tab.contentType === 'terminal') {
        ownerTabIds.add(tab.entityId)
        ownerTabIds.add(tab.id)
      }
    }
    deleteMapKey('tabsByWorktree', ownerKey)
    for (const tabId of ownerTabIds) {
      removedTabIds.add(tabId)
      for (const field of OWNER_TAB_KEYED_FIELDS) {
        deleteMapKey(field, tabId)
      }
      if (activeTabIdBefore === tabId) {
        clearActiveTabId = true
      }
    }
    for (const file of session.openFilesByWorktree?.[ownerKey] ?? []) {
      for (const id of markdownFileIdCandidates(
        file.filePath,
        ownerKey,
        file.runtimeEnvironmentId
      )) {
        removedFileIds.add(id)
      }
    }
    const shouldAdvanceTopologyRevision =
      typeof options.advanceTerminalTopologyRevision === 'function'
        ? options.advanceTerminalTopologyRevision(ownerKey)
        : Boolean(options.advanceTerminalTopologyRevision)
    if (shouldAdvanceTopologyRevision) {
      const repoId = getRepoIdFromWorktreeId(ownerKey)
      const currentRevs = (next ?? session).terminalTopologyRevisionByRepoId
      let revisions: Record<string, number>
      if (clonedMaps.has('terminalTopologyRevisionByRepoId') && currentRevs) {
        revisions = currentRevs
      } else {
        revisions = { ...currentRevs }
        Reflect.set(draft(), 'terminalTopologyRevisionByRepoId', revisions)
        clonedMaps.add('terminalTopologyRevisionByRepoId')
      }
      revisions[repoId] = (revisions[repoId] ?? 0) + 1
    }
    const browserWorkspaces = session.browserTabsByWorktree?.[ownerKey] ?? []
    deleteMapKey('browserTabsByWorktree', ownerKey)
    for (const workspace of browserWorkspaces) {
      deleteMapKey('browserPagesByWorkspace', workspace.id)
    }
    for (const field of OWNER_KEYED_FIELDS) {
      deleteMapKey(field, ownerKey)
    }
    if (
      session.activeWorkspaceKey === ownerKey ||
      session.activeWorkspaceKey === worktreeWorkspaceKey(ownerKey)
    ) {
      clearActiveWorkspaceKey = true
    }
    if (session.activeWorktreeId === ownerKey) {
      clearActiveWorktreeId = true
    }
  }
  if (clearActiveTabId && session.activeTabId !== null) {
    Reflect.set(draft(), 'activeTabId', null)
  }
  if (clearActiveWorkspaceKey && session.activeWorkspaceKey !== null) {
    Reflect.set(draft(), 'activeWorkspaceKey', null)
  }
  if (clearActiveWorktreeId && session.activeWorktreeId !== null) {
    Reflect.set(draft(), 'activeWorktreeId', null)
  }
  if (removedTabIds.size > 0) {
    for (const field of OWNER_PANE_KEYED_FIELDS) {
      const record = readField(field)
      if (!isPlainRecord(record)) {
        continue
      }
      for (const paneKey of Object.keys(record)) {
        const separator = paneKey.lastIndexOf(':')
        if (separator > 0 && removedTabIds.has(paneKey.slice(0, separator))) {
          deleteMapKey(field, paneKey)
        }
      }
    }
  }
  for (const field of OWNER_ROW_FIELDS) {
    const record = readField(field)
    if (!isPlainRecord(record)) {
      continue
    }
    for (const [key, row] of Object.entries(record)) {
      const worktreeId = sessionRowWorktreeId(row)
      if (worktreeId && ownerKeys.has(worktreeId)) {
        deleteMapKey(field, key)
      }
    }
  }
  if (removedFileIds.size > 0 && session.markdownFrontmatterVisible) {
    const candidateIds = new Set<string>()
    for (const id of removedFileIds) {
      if (Object.hasOwn(session.markdownFrontmatterVisible, id)) {
        candidateIds.add(id)
      }
    }
    if (candidateIds.size > 0) {
      const remainingOpenFiles = (next ?? session).openFilesByWorktree
      for (const [ownerKey, files] of Object.entries(remainingOpenFiles ?? {})) {
        for (const file of files) {
          for (const id of markdownFileIdCandidates(
            file.filePath,
            ownerKey,
            file.runtimeEnvironmentId
          )) {
            candidateIds.delete(id)
          }
        }
        if (candidateIds.size === 0) {
          break
        }
      }
      for (const id of candidateIds) {
        deleteMapKey('markdownFrontmatterVisible', id)
      }
    }
  }
  if (session.lastVisitedAtByWorktreeId) {
    for (const key of Object.keys(session.lastVisitedAtByWorktreeId)) {
      const rawId = isWorktreeHostIdentity(key) ? getWorktreeIdFromHostIdentity(key) : key
      if (ownerKeys.has(key) || ownerKeys.has(rawId)) {
        deleteMapKey('lastVisitedAtByWorktreeId', key)
      }
    }
  }
  if (session.activeWorktreeIdsOnShutdown?.some((worktreeId) => ownerKeys.has(worktreeId))) {
    Reflect.set(
      draft(),
      'activeWorktreeIdsOnShutdown',
      session.activeWorktreeIdsOnShutdown.filter((worktreeId) => !ownerKeys.has(worktreeId))
    )
  }
  return next ?? session
}
