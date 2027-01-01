import type { AppState } from '../../../types'
import type { Tab, TabGroup } from '../../../../../../shared/workspace-layout/tab-groups/tab-types'
import type { PersistedOpenFile } from '../../../../../../shared/workspace-session/workspace-session-state-types'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../../../shared/workspace/identity/floating-workspace-id'
import { ownedEditorSshExecutionHostId } from '#shared/workspace-session/workspace-session-pane-ownership'
import type { OpenFile } from '../types/open-file'
import { isEditorTabContentType } from '../tabs/editor-tab-content-type'
import { buildOwnedEditorFileId, runtimeOwnerKey } from './editor-file-ids'
import { recordDraft, tabBucketDraft } from '../../../record-transitions/keyed-record-transitions'

export function shouldHydrateWithOwnedEditorFileId(
  worktreeId: string,
  runtimeEnvironmentId: string | null | undefined
): boolean {
  return (
    worktreeId === FLOATING_TERMINAL_WORKTREE_ID || runtimeOwnerKey(runtimeEnvironmentId) !== null
  )
}

export function addEditorFileIdMigration(
  migrationsByWorktree: Record<string, Map<string, string>>,
  worktreeId: string,
  from: string,
  to: string
): void {
  if (from === to) {
    return
  }
  const migrations =
    migrationsByWorktree[worktreeId] ?? (migrationsByWorktree[worktreeId] = new Map())
  migrations.set(from, to)
}

export type LegacyHydratedEditorFile = Pick<
  OpenFile,
  | 'id'
  | 'filePath'
  | 'worktreeId'
  | 'runtimeEnvironmentId'
  | 'executionHostId'
  | 'markdownPreviewSourceFileId'
>

export class LegacyHydratedEditorFileIndex {
  private readonly filesByPath = new Map<string, Map<string, string>>()
  private readonly ownersById = new Map<string, Set<string>>()

  private ownerKey(
    worktreeId: string,
    runtimeEnvironmentId: string | null | undefined,
    executionHostId?: string | null
  ): string {
    return JSON.stringify([
      worktreeId,
      runtimeOwnerKey(runtimeEnvironmentId),
      ownedEditorSshExecutionHostId(executionHostId) ?? null
    ])
  }

  resolve(file: PersistedOpenFile, worktreeId: string): string {
    const owner = this.ownerKey(worktreeId, file.runtimeEnvironmentId, file.executionHostId)
    const existing = this.filesByPath.get(file.filePath)?.get(owner)
    if (existing !== undefined) {
      return existing
    }
    const occupied = this.ownersById.get(file.filePath)
    return occupied && (occupied.size > 1 || !occupied.has(owner))
      ? buildOwnedEditorFileId(
          file.filePath,
          worktreeId,
          file.runtimeEnvironmentId,
          file.executionHostId
        )
      : file.filePath
  }

  add(file: LegacyHydratedEditorFile): void {
    const owner = this.ownerKey(file.worktreeId, file.runtimeEnvironmentId, file.executionHostId)
    let files = this.filesByPath.get(file.filePath)
    if (!files) {
      files = new Map()
      this.filesByPath.set(file.filePath, files)
    }
    if (!files.has(owner)) {
      files.set(owner, file.id)
    }
    this.addIdOwner(file.id, owner)
    if (file.markdownPreviewSourceFileId !== undefined) {
      this.addIdOwner(file.markdownPreviewSourceFileId, owner)
    }
  }

  private addIdOwner(id: string, owner: string): void {
    let owners = this.ownersById.get(id)
    if (!owners) {
      owners = new Set()
      this.ownersById.set(id, owners)
    }
    owners.add(owner)
  }
}

export function migrateEditorFileId(
  migrationsByWorktree: Record<string, Map<string, string>>,
  worktreeId: string,
  fileId: string | null | undefined
): string | null {
  if (!fileId) {
    return null
  }
  return migrationsByWorktree[worktreeId]?.get(fileId) ?? fileId
}

export function dedupeEditorTabOrder(tabIds: string[], validTabIds: Set<string>): string[] {
  const seen = new Set<string>()
  const result: string[] = []
  for (const tabId of tabIds) {
    if (!validTabIds.has(tabId) || seen.has(tabId)) {
      continue
    }
    seen.add(tabId)
    result.push(tabId)
  }
  return result
}

export function areStringArraysEqual(
  a: readonly string[] | undefined,
  b: readonly string[] | undefined
): boolean {
  if (a === b) {
    return true
  }
  if (!a || !b || a.length !== b.length) {
    return false
  }
  return a.every((value, index) => value === b[index])
}

export function migrateHydratedEditorTabsAndGroups(
  state: Pick<AppState, 'unifiedTabsByWorktree' | 'groupsByWorktree'>,
  migrationsByWorktree: Record<string, Map<string, string>>,
  /** Old file id → the label of a file that got a new name. */
  labels?: ReadonlyMap<string, string>
): Partial<Pick<AppState, 'unifiedTabsByWorktree' | 'groupsByWorktree'>> {
  const tabsDraft = tabBucketDraft<Tab>(state.unifiedTabsByWorktree)
  const tabIdMigrationsByWorktree: Record<string, Map<string, string>> = {}

  for (const [worktreeId, idMigrations] of Object.entries(migrationsByWorktree)) {
    const tabs = state.unifiedTabsByWorktree[worktreeId]
    if (!tabs) {
      continue
    }
    const tabIdMigrations = new Map<string, string>()
    let bucketChanged = false
    const nextTabs = tabs.map((tab) => {
      // Live-move rekey covers all editor-family tabs, including diff/conflict/check-details.
      if (!isEditorTabContentType(tab.contentType)) {
        return tab
      }
      const nextId = idMigrations.get(tab.id) ?? tab.id
      const nextEntityId = idMigrations.get(tab.entityId) ?? tab.entityId
      if (nextId === tab.id && nextEntityId === tab.entityId) {
        return tab
      }
      bucketChanged = true
      if (nextId !== tab.id) {
        tabIdMigrations.set(tab.id, nextId)
      }
      return {
        ...tab,
        id: nextId,
        entityId: nextEntityId,
        label: labels?.get(tab.entityId) ?? tab.label
      }
    })
    if (tabIdMigrations.size > 0) {
      tabIdMigrationsByWorktree[worktreeId] = tabIdMigrations
    }
    if (bucketChanged) {
      tabsDraft.set(worktreeId, nextTabs)
    }
  }

  const groupsDraft = recordDraft<TabGroup[]>(state.groupsByWorktree)
  for (const [worktreeId, tabIdMigrations] of Object.entries(tabIdMigrationsByWorktree)) {
    const groups = state.groupsByWorktree[worktreeId]
    if (!groups) {
      continue
    }
    const validTabIds = new Set((tabsDraft.get(worktreeId) ?? []).map((tab) => tab.id))
    let bucketChanged = false
    const nextGroups = groups.map((group) => {
      const tabOrder = dedupeEditorTabOrder(
        group.tabOrder.map((tabId) => tabIdMigrations.get(tabId) ?? tabId),
        validTabIds
      )
      const activeTabId = group.activeTabId
        ? (tabIdMigrations.get(group.activeTabId) ?? group.activeTabId)
        : null
      const validActiveTabId = activeTabId && validTabIds.has(activeTabId) ? activeTabId : null
      const recentTabIds = group.recentTabIds
        ? dedupeEditorTabOrder(
            group.recentTabIds.map((tabId) => tabIdMigrations.get(tabId) ?? tabId),
            validTabIds
          )
        : group.recentTabIds
      if (
        validActiveTabId === group.activeTabId &&
        areStringArraysEqual(tabOrder, group.tabOrder) &&
        areStringArraysEqual(recentTabIds, group.recentTabIds)
      ) {
        return group
      }
      bucketChanged = true
      return {
        ...group,
        activeTabId: validActiveTabId,
        tabOrder,
        recentTabIds
      }
    })
    if (bucketChanged) {
      groupsDraft.set(worktreeId, nextGroups)
    }
  }

  const unifiedTabsByWorktree = tabsDraft.finish()
  const groupsByWorktree = groupsDraft.finish()
  return {
    ...(unifiedTabsByWorktree !== state.unifiedTabsByWorktree ? { unifiedTabsByWorktree } : {}),
    ...(groupsByWorktree !== state.groupsByWorktree ? { groupsByWorktree } : {})
  }
}
