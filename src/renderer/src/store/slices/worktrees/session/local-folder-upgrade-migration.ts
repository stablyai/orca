import { LOCAL_EXECUTION_HOST_ID } from '../../../../../../shared/execution-host/execution-host'
import {
  browserWorktreeRefMatches,
  remapBrowserWorktreeRef
} from '../../../../../../shared/browser/workspaces/browser-page-doc-location'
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
import type { TabGroup } from '../../../../../../shared/workspace-layout/tab-groups/tab-types'
import {
  replaceRecordEntries,
  replaceTabBuckets
} from '../../../record-transitions/keyed-record-transitions'
import { getTabIdFromPaneKey } from '../../../terminals/pty/terminal-pty-identities'
import { selectFolderWorkspaces } from '../../../workspaces/catalog/workspace-record-fields'
import type { AppState } from '../../../types'
import {
  copyWorktreeEntry,
  partitionActivePointer,
  partitionHostGroups,
  partitionRecordEntry,
  partitionTabBuckets,
  partitionTabOrder,
  pickActiveId,
  pruneAndRemapLayoutForGroups
} from './local-folder-upgrade-layout'

function isRemoteHost(executionHostId: string | undefined): boolean {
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
    (s.unifiedTabsByWorktree[oldWorktreeId] ?? []).some((tab) => isRemoteHost(tab.executionHostId))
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
    isRemoteHost(s.activeWorkspaceExecutionHostId ?? undefined)
  )
}

/** Moves only local-host tabs, groups, layouts, browsers, files, and active selection when a remote twin shares `oldWorktreeId`. */
export function buildLocalFolderUpgradeRenameState(
  s: AppState,
  oldWorktreeId: string,
  newWorktreeId: string
): Partial<AppState> {
  if (oldWorktreeId === newWorktreeId) {
    return {}
  }
  const unified = partitionTabBuckets(
    s.unifiedTabsByWorktree,
    oldWorktreeId,
    newWorktreeId,
    (tab) => isRemoteHost(tab.executionHostId)
  )
  const remoteTabIds = new Set(unified.remoteTabs.map((tab) => tab.id))
  const remoteTerminalIds = new Set(
    unified.remoteTabs.flatMap((tab) =>
      tab.contentType === 'terminal' ? [tab.id, tab.entityId] : []
    )
  )
  const remoteBrowserIds = new Set(
    unified.remoteTabs.filter((tab) => tab.contentType === 'browser').map((tab) => tab.entityId)
  )
  const remoteEditorEntityIds = new Set(
    unified.remoteTabs.filter((tab) => tab.contentType === 'editor').map((tab) => tab.entityId)
  )
  const tabs = partitionTabBuckets(
    s.tabsByWorktree,
    oldWorktreeId,
    newWorktreeId,
    (tab) => remoteTabIds.has(tab.id) || remoteTerminalIds.has(tab.id)
  )

  const patch: Partial<AppState> = {}
  if (unified.next) {
    patch.unifiedTabsByWorktree = unified.next
  }
  if (tabs.next) {
    patch.tabsByWorktree = tabs.next
  }

  let remoteGroups: TabGroup[] = []
  let localGroups: TabGroup[] = []
  let localGroupIdMap = new Map<string, string>()
  let originalLocalGroupIds = new Set<string>()
  if (unified.localTabs.length > 0 && oldWorktreeId in s.groupsByWorktree) {
    ;({ remoteGroups, localGroups, localGroupIdMap, originalLocalGroupIds } = partitionHostGroups(
      s.groupsByWorktree,
      oldWorktreeId,
      newWorktreeId,
      remoteTabIds,
      unified.remoteTabs.length > 0
    ))
    if (localGroupIdMap.size > 0 && patch.unifiedTabsByWorktree?.[newWorktreeId]) {
      patch.unifiedTabsByWorktree = replaceTabBuckets(patch.unifiedTabsByWorktree, [
        [
          newWorktreeId,
          patch.unifiedTabsByWorktree[newWorktreeId].map((tab) => {
            const nextGroupId = localGroupIdMap.get(tab.groupId)
            return nextGroupId ? { ...tab, groupId: nextGroupId } : tab
          })
        ]
      ])
    }
    patch.groupsByWorktree = replaceRecordEntries(s.groupsByWorktree, [
      [oldWorktreeId, remoteGroups.length > 0 ? remoteGroups : null],
      ...(localGroups.length > 0 ? [[newWorktreeId, localGroups] as const] : [])
    ])
  }

  const remoteGroupIds = new Set(remoteGroups.map((group) => group.id))
  const localGroupIds = new Set(localGroups.map((group) => group.id))
  if (unified.localTabs.length > 0 && oldWorktreeId in s.layoutByWorktree) {
    const existingLayout = s.layoutByWorktree[oldWorktreeId]
    const localLayout = pruneAndRemapLayoutForGroups(
      existingLayout,
      originalLocalGroupIds,
      localGroupIdMap
    )
    patch.layoutByWorktree = replaceRecordEntries(s.layoutByWorktree, [
      [oldWorktreeId, pruneAndRemapLayoutForGroups(existingLayout, remoteGroupIds)],
      ...(localLayout ? [[newWorktreeId, localLayout] as const] : [])
    ])
  }
  if (unified.localTabs.length > 0 && oldWorktreeId in s.activeGroupIdByWorktree) {
    const prevActive = s.activeGroupIdByWorktree[oldWorktreeId]
    const mappedPrevActive = prevActive
      ? (localGroupIdMap.get(prevActive) ?? prevActive)
      : prevActive
    const localActive = pickActiveId(mappedPrevActive, localGroupIds, localGroups[0]?.id ?? null)
    patch.activeGroupIdByWorktree = replaceRecordEntries(s.activeGroupIdByWorktree, [
      [oldWorktreeId, pickActiveId(prevActive, remoteGroupIds, remoteGroups[0]?.id ?? null)],
      ...(localActive ? [[newWorktreeId, localActive] as const] : [])
    ])
  }
  if (unified.localTabs.length > 0) {
    const localTabIds = new Set(unified.localTabs.map((tab) => tab.id))
    const localTermIds = new Set(tabs.localTabs.map((tab) => tab.id))
    const remoteTermIds = new Set(tabs.remoteTabs.map((tab) => tab.id))
    const nextActiveTab = partitionActivePointer(
      s.activeTabIdByWorktree,
      oldWorktreeId,
      newWorktreeId,
      remoteTermIds,
      tabs.remoteTabs[0]?.id ?? null,
      tabs.remoteTabs.length > 0,
      localTermIds,
      tabs.localTabs[0]?.id ?? null,
      tabs.localTabs.length > 0
    )
    if (nextActiveTab) {
      patch.activeTabIdByWorktree = nextActiveTab
    }
    const nextOrder = partitionTabOrder(
      s.tabBarOrderByWorktree,
      oldWorktreeId,
      newWorktreeId,
      remoteTabIds,
      localTabIds
    )
    if (nextOrder) {
      patch.tabBarOrderByWorktree = nextOrder
    }
    const nextTabType = copyWorktreeEntry(s.activeTabTypeByWorktree, oldWorktreeId, newWorktreeId)
    if (nextTabType) {
      patch.activeTabTypeByWorktree = nextTabType
    }
    const nextDefaults = copyWorktreeEntry(
      s.defaultTerminalTabsAppliedByWorktreeId,
      oldWorktreeId,
      newWorktreeId
    )
    if (nextDefaults) {
      patch.defaultTerminalTabsAppliedByWorktreeId = nextDefaults
    }
    const splitMarks = s.splitLandingGroupIds ?? {}
    if (Object.values(splitMarks).includes(oldWorktreeId)) {
      const nextMarks: Record<string, string> = { ...splitMarks }
      for (const [groupId, ownerId] of Object.entries(splitMarks)) {
        if (ownerId !== oldWorktreeId) {
          continue
        }
        const mintedId = localGroupIdMap.get(groupId)
        if (mintedId) {
          nextMarks[mintedId] = newWorktreeId
        } else if (localGroupIds.has(groupId) && !remoteGroupIds.has(groupId)) {
          nextMarks[groupId] = newWorktreeId
        }
      }
      patch.splitLandingGroupIds = nextMarks
    }
  }

  const oldWorktreePath = splitWorktreeIdForFilesystem(oldWorktreeId)?.worktreePath
  const newWorktreePath = splitWorktreeIdForFilesystem(newWorktreeId)?.worktreePath
  const remapBrowser = <T extends BrowserPage | BrowserWorkspace>(value: T): T =>
    remapBrowserWorktreeRef(value, oldWorktreeId, newWorktreeId, oldWorktreePath, newWorktreePath)

  const existingBrowsers = s.browserTabsByWorktree?.[oldWorktreeId] ?? []
  const remoteBrowsers = existingBrowsers.filter((ws) => remoteBrowserIds.has(ws.id))
  const localBrowsers = existingBrowsers
    .filter((ws) => !remoteBrowserIds.has(ws.id))
    .map(remapBrowser)
  const localBrowserIds = new Set(localBrowsers.map((ws) => ws.id))
  if (localBrowsers.length > 0) {
    const nextBrowsers = partitionRecordEntry(
      s.browserTabsByWorktree,
      oldWorktreeId,
      newWorktreeId,
      remoteBrowsers.length > 0 ? remoteBrowsers : undefined,
      localBrowsers
    )
    if (nextBrowsers) {
      patch.browserTabsByWorktree = nextBrowsers
    }
    const nextActiveBrowsers = partitionActivePointer(
      s.activeBrowserTabIdByWorktree,
      oldWorktreeId,
      newWorktreeId,
      remoteBrowserIds,
      remoteBrowsers[0]?.id ?? null,
      remoteBrowsers.length > 0,
      localBrowserIds,
      localBrowsers[0]?.id ?? null,
      true
    )
    if (nextActiveBrowsers) {
      patch.activeBrowserTabIdByWorktree = nextActiveBrowsers
    }
  }

  const currentBrowserPages = s.browserPagesByWorkspace ?? {}
  const movedBrowserPageWorkspaceIds = new Set(
    Object.entries(currentBrowserPages)
      .filter(
        ([workspaceId, pages]) =>
          localBrowserIds.has(workspaceId) &&
          pages.some((page) => browserWorktreeRefMatches(page, oldWorktreeId))
      )
      .map(([workspaceId]) => workspaceId)
  )
  if (movedBrowserPageWorkspaceIds.size > 0) {
    patch.browserPagesByWorkspace = Object.fromEntries(
      Object.entries(currentBrowserPages).map(([workspaceId, pages]) => [
        workspaceId,
        movedBrowserPageWorkspaceIds.has(workspaceId) ? pages.map(remapBrowser) : pages
      ])
    )
  }

  const shouldMoveFile = (file: NonNullable<AppState['openFiles']>[number]) =>
    file.worktreeId === oldWorktreeId &&
    !remoteEditorEntityIds.has(file.id) &&
    !file.runtimeEnvironmentId
  if (s.openFiles?.some(shouldMoveFile)) {
    patch.openFiles = s.openFiles.map((file) =>
      shouldMoveFile(file) ? { ...file, worktreeId: newWorktreeId } : file
    )
  }

  const currentSleeping = s.sleepingAgentSessionsByPaneKey ?? {}
  const movedSleeping = Object.entries(currentSleeping).flatMap(([paneKey, record]) => {
    const tabId = record.tabId ?? getTabIdFromPaneKey(paneKey)
    return record.worktreeId === oldWorktreeId &&
      !record.connectionId &&
      !remoteTabIds.has(paneKey) &&
      (!tabId || (!remoteTabIds.has(tabId) && !remoteTerminalIds.has(tabId)))
      ? [[paneKey, { ...record, worktreeId: newWorktreeId }] as const]
      : []
  })
  if (movedSleeping.length > 0) {
    patch.sleepingAgentSessionsByPaneKey = replaceRecordEntries(currentSleeping, movedSleeping)
  }

  if (
    s.activeWorktreeId === oldWorktreeId &&
    !isRemoteHost(s.activeWorkspaceExecutionHostId ?? undefined)
  ) {
    patch.activeWorktreeId = newWorktreeId
    if (s.activeWorkspaceKey === workspaceKeyOfRow(oldWorktreeId)) {
      patch.activeWorkspaceKey = workspaceKeyOfRow(newWorktreeId)
    }
  }
  return patch
}
