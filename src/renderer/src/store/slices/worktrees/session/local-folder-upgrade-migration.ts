import { LOCAL_EXECUTION_HOST_ID } from '../../../../../../shared/execution-host/execution-host'
import { getFolderWorkspaceHostId } from '../../../../../../shared/folder-workspaces/folder-workspace-host-id'
import {
  folderWorkspaceKey,
  workspaceKeyOfRow
} from '../../../../../../shared/workspace/identity/workspace-scope'
import type { TabGroup } from '../../../../../../shared/workspace-layout/tab-groups/tab-types'
import {
  replaceRecordEntries,
  replaceTabBuckets
} from '../../../record-transitions/keyed-record-transitions'
import { selectFolderWorkspaces } from '../../../workspaces/catalog/workspace-record-fields'
import type { AppState } from '../../../types'

function isRemoteTabExecutionHost(executionHostId: string | undefined): boolean {
  return Boolean(executionHostId && executionHostId !== LOCAL_EXECUTION_HOST_ID)
}

function partitionGroup(
  group: TabGroup,
  keep: (id: string) => boolean,
  targetWorktreeId: string
): TabGroup {
  const tabOrder = group.tabOrder.filter(keep)
  const recentTabIds = group.recentTabIds?.filter(keep)
  const activeTabId =
    group.activeTabId && tabOrder.includes(group.activeTabId)
      ? group.activeTabId
      : (tabOrder[0] ?? null)
  return {
    ...group,
    worktreeId: targetWorktreeId,
    tabOrder,
    activeTabId,
    ...(recentTabIds !== undefined ? { recentTabIds } : {})
  }
}

export function hasRemoteFolderTwin(s: AppState, oldWorktreeId: string): boolean {
  if (
    (selectFolderWorkspaces(s) ?? []).some(
      (folder) =>
        folderWorkspaceKey(folder.id) === oldWorktreeId &&
        getFolderWorkspaceHostId(folder, s.projectGroups ?? []) !== LOCAL_EXECUTION_HOST_ID
    )
  ) {
    return true
  }
  if (
    (s.unifiedTabsByWorktree[oldWorktreeId] ?? []).some((tab) =>
      isRemoteTabExecutionHost(tab.executionHostId)
    )
  ) {
    return true
  }
  if (
    (s.openFiles ?? []).some(
      (file) => file.worktreeId === oldWorktreeId && Boolean(file.runtimeEnvironmentId)
    )
  ) {
    return true
  }
  return (
    s.activeWorktreeId === oldWorktreeId &&
    isRemoteTabExecutionHost(s.activeWorkspaceExecutionHostId ?? undefined)
  )
}

/** Moves only local-host tabs, groups, layouts, files, and active selection during a twin-safe upgrade. */
export function buildLocalFolderUpgradeRenameState(
  s: AppState,
  oldWorktreeId: string,
  newWorktreeId: string
): Partial<AppState> {
  if (oldWorktreeId === newWorktreeId) {
    return {}
  }
  const existingUnified = s.unifiedTabsByWorktree[oldWorktreeId] ?? []
  const remoteUnified = existingUnified.filter((tab) =>
    isRemoteTabExecutionHost(tab.executionHostId)
  )
  const localUnified = existingUnified
    .filter((tab) => !isRemoteTabExecutionHost(tab.executionHostId))
    .map((tab) => ({ ...tab, worktreeId: newWorktreeId }))
  const remoteTabIds = new Set(remoteUnified.map((tab) => tab.id))

  const patch: Partial<AppState> = {}
  if (oldWorktreeId in s.unifiedTabsByWorktree) {
    patch.unifiedTabsByWorktree = replaceTabBuckets(s.unifiedTabsByWorktree, [
      [oldWorktreeId, remoteUnified.length > 0 ? remoteUnified : null],
      ...(localUnified.length > 0 ? [[newWorktreeId, localUnified] as const] : [])
    ])
  }

  if (oldWorktreeId in s.tabsByWorktree) {
    const existingTabs = s.tabsByWorktree[oldWorktreeId] ?? []
    const remoteTermTabs = existingTabs.filter((tab) => remoteTabIds.has(tab.id))
    const localTermTabs = existingTabs
      .filter((tab) => !remoteTabIds.has(tab.id))
      .map((tab) => ({ ...tab, worktreeId: newWorktreeId }))
    patch.tabsByWorktree = replaceTabBuckets(s.tabsByWorktree, [
      [oldWorktreeId, remoteTermTabs.length > 0 ? remoteTermTabs : null],
      ...(localTermTabs.length > 0 ? [[newWorktreeId, localTermTabs] as const] : [])
    ])
  }

  if (oldWorktreeId in s.groupsByWorktree) {
    const existingGroups = s.groupsByWorktree[oldWorktreeId] ?? []
    const remoteGroups = existingGroups
      .map((group) => partitionGroup(group, (id) => remoteTabIds.has(id), oldWorktreeId))
      .filter(
        (group) =>
          group.tabOrder.length > 0 || (remoteUnified.length > 0 && existingGroups.length === 1)
      )
    const localGroups = existingGroups
      .map((group) => partitionGroup(group, (id) => !remoteTabIds.has(id), newWorktreeId))
      .filter(
        (group) =>
          group.tabOrder.length > 0 || (localUnified.length > 0 && existingGroups.length === 1)
      )
    patch.groupsByWorktree = replaceRecordEntries(s.groupsByWorktree, [
      [oldWorktreeId, remoteGroups.length > 0 ? remoteGroups : null],
      ...(localGroups.length > 0 ? [[newWorktreeId, localGroups] as const] : [])
    ])
  }

  if (oldWorktreeId in s.layoutByWorktree && localUnified.length > 0) {
    patch.layoutByWorktree = replaceRecordEntries(s.layoutByWorktree, [
      [newWorktreeId, s.layoutByWorktree[oldWorktreeId]]
    ])
  }
  if (oldWorktreeId in s.activeGroupIdByWorktree && localUnified.length > 0) {
    patch.activeGroupIdByWorktree = replaceRecordEntries(s.activeGroupIdByWorktree, [
      [newWorktreeId, s.activeGroupIdByWorktree[oldWorktreeId]]
    ])
  }

  if (
    s.openFiles?.some(
      (file) =>
        file.worktreeId === oldWorktreeId &&
        !remoteTabIds.has(file.id) &&
        !file.runtimeEnvironmentId
    )
  ) {
    patch.openFiles = s.openFiles.map((file) =>
      file.worktreeId === oldWorktreeId && !remoteTabIds.has(file.id) && !file.runtimeEnvironmentId
        ? { ...file, worktreeId: newWorktreeId }
        : file
    )
  }

  const currentSleeping = s.sleepingAgentSessionsByPaneKey ?? {}
  const movedSleeping = Object.entries(currentSleeping).flatMap(([paneKey, record]) =>
    record.worktreeId === oldWorktreeId && !remoteTabIds.has(paneKey) && !record.connectionId
      ? [[paneKey, { ...record, worktreeId: newWorktreeId }] as const]
      : []
  )
  if (movedSleeping.length > 0) {
    patch.sleepingAgentSessionsByPaneKey = replaceRecordEntries(currentSleeping, movedSleeping)
  }

  const localTwinActive =
    s.activeWorktreeId === oldWorktreeId &&
    !isRemoteTabExecutionHost(s.activeWorkspaceExecutionHostId ?? undefined)
  if (localTwinActive) {
    patch.activeWorktreeId = newWorktreeId
    if (s.activeWorkspaceKey === workspaceKeyOfRow(oldWorktreeId)) {
      patch.activeWorkspaceKey = workspaceKeyOfRow(newWorktreeId)
    }
  }

  return patch
}
