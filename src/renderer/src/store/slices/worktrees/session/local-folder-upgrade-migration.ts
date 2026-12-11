import { LOCAL_EXECUTION_HOST_ID } from '../../../../../../shared/execution-host/execution-host'
import { remapBrowserPageDocLocation } from '../../../../../../shared/browser/workspaces/browser-page-doc-location'
import type {
  BrowserPage,
  BrowserWorkspace
} from '../../../../../../shared/browser/workspaces/browser-workspace-types'
import { getFolderWorkspaceHostId } from '../../../../../../shared/folder-workspaces/folder-workspace-host-id'
import { splitWorktreeIdForFilesystem } from '../../../../../../shared/worktree/id'
import {
  folderWorkspaceKey,
  workspaceKeyOfRow
} from '../../../../../../shared/workspace/identity/workspace-scope'
import { replaceRecordEntries } from '../../../record-transitions/keyed-record-transitions'
import { selectFolderWorkspaces } from '../../../workspaces/catalog/workspace-record-fields'
import type { AppState } from '../../../types'
import { renameWorktreeLayoutKeys } from '../../tabs/rename-worktree-layout'

function isRemoteTabExecutionHost(executionHostId: string | undefined): boolean {
  return Boolean(executionHostId && executionHostId !== LOCAL_EXECUTION_HOST_ID)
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
  const remoteTabIds = new Set(remoteUnified.map((tab) => tab.id))
  const remoteBrowserIds = new Set(
    remoteUnified.filter((tab) => tab.contentType === 'browser').map((tab) => tab.entityId)
  )
  const oldWorktreePath = splitWorktreeIdForFilesystem(oldWorktreeId)?.worktreePath
  const newWorktreePath = splitWorktreeIdForFilesystem(newWorktreeId)?.worktreePath
  const withNewBrowserWorktreeId = <T extends BrowserPage | BrowserWorkspace>(value: T): T => {
    const renamedValue =
      value.worktreeId === oldWorktreeId ? { ...value, worktreeId: newWorktreeId } : value
    return value.docLocation?.worktreeId === oldWorktreeId
      ? {
          ...renamedValue,
          docLocation: remapBrowserPageDocLocation(
            value.docLocation,
            oldWorktreeId,
            newWorktreeId,
            oldWorktreePath,
            newWorktreePath
          )
        }
      : renamedValue
  }

  const patch: Partial<AppState> = {
    ...renameWorktreeLayoutKeys(s, oldWorktreeId, newWorktreeId, withNewBrowserWorktreeId, {
      preserveRemoteHost: true
    })
  }

  const localBrowserIds = new Set(
    (s.browserTabsByWorktree?.[oldWorktreeId] ?? [])
      .filter((ws) => !remoteBrowserIds.has(ws.id))
      .map((ws) => ws.id)
  )
  const currentBrowserPages = s.browserPagesByWorkspace ?? {}
  const movedBrowserPages = Object.entries(currentBrowserPages).filter(
    ([workspaceId, pages]) =>
      localBrowserIds.has(workspaceId) &&
      pages.some(
        (page) =>
          page.worktreeId === oldWorktreeId || page.docLocation?.worktreeId === oldWorktreeId
      )
  )
  if (movedBrowserPages.length > 0) {
    const movedIds = new Set(movedBrowserPages.map(([workspaceId]) => workspaceId))
    patch.browserPagesByWorkspace = Object.fromEntries(
      Object.entries(currentBrowserPages).map(([workspaceId, pages]) => [
        workspaceId,
        movedIds.has(workspaceId) ? pages.map(withNewBrowserWorktreeId) : pages
      ])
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
