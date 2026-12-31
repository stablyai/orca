import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import {
  browserWorktreeRefMatches,
  remapBrowserWorktreeRef
} from '#shared/browser/workspaces/browser-page-doc-location'
import type {
  BrowserPage,
  BrowserWorkspace
} from '#shared/browser/workspaces/browser-workspace-types'
import { getFolderWorkspaceHostId } from '#shared/folder-workspaces/folder-workspace-host-id'
import { splitWorktreeIdForFilesystem } from '#shared/worktree/id'
import { folderWorkspaceKey, workspaceKeyOfRow } from '#shared/workspace/identity/workspace-scope'
import type { TabGroup } from '#shared/workspace-layout/tab-groups/tab-types'
import {
  replaceRecordEntries,
  replaceTabBuckets
} from '../../../record-transitions/keyed-record-transitions'
import {
  renameWorktreeLayoutKeys,
  type WorktreeLayoutRenameValues
} from '../../tabs/rename-worktree-layout'
import { getTabIdFromPaneKey } from '../../../terminals/pty/terminal-pty-identities'
import { selectFolderWorkspaces } from '../../../workspaces/catalog/workspace-record-fields'
import type { AppState } from '../../../types'
import { renameStrandedDrafts } from '@/lib/editor/unsaved-files/renamed-workspace-drafts'
import type { PersistedUIWriteBaseline } from '../../ui/persisted-ui-write-baseline'
import {
  rekeyHostQualifiedEntries,
  renameNavHistory,
  renameWorkspaceUnreadState
} from './host-qualified-rename'
import type { WorktreeKeyedField } from '../teardown/per-worktree-state-maps'
import {
  copyWorktreeEntry,
  partitionActiveByItems,
  partitionHostGroups,
  partitionRecordEntry,
  partitionSplitLandingMarks,
  partitionTabBuckets,
  partitionTabOrder,
  pickActiveId,
  pruneAndRemapLayoutForGroups,
  remapLocalBrowserPageRecord
} from './local-folder-upgrade-layout'

/** Saved choices under the shared id: both twins keep them, since no entry names its host. */
const COPIED_PREFERENCES: Record<
  Extract<keyof PersistedUIWriteBaseline, WorktreeKeyedField>,
  true
> = {
  explorerDisplayRootByWorktree: true,
  gitGraphFiltersByWorktree: true,
  showDotfilesByWorktree: true,
  notificationsMutedByWorktree: true
}

function isRemoteHost(executionHostId: string | undefined): boolean {
  return Boolean(executionHostId && executionHostId !== LOCAL_EXECUTION_HOST_ID)
}

export function hasRemoteFolderTwin(s: AppState, oldWorktreeId: string): boolean {
  return (
    (selectFolderWorkspaces(s) ?? []).some(
      (folder) =>
        folderWorkspaceKey(folder.id) === oldWorktreeId &&
        getFolderWorkspaceHostId(folder, s.projectGroups ?? []) !== LOCAL_EXECUTION_HOST_ID
    ) ||
    (s.unifiedTabsByWorktree[oldWorktreeId] ?? []).some((tab) =>
      isRemoteHost(tab.executionHostId)
    ) ||
    (s.openFiles ?? []).some(
      (file) => file.worktreeId === oldWorktreeId && Boolean(file.runtimeEnvironmentId)
    ) ||
    (s.activeWorktreeId === oldWorktreeId &&
      isRemoteHost(s.activeWorkspaceExecutionHostId ?? undefined))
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

  const layoutValues: WorktreeLayoutRenameValues = {
    unifiedBuckets: unified.next,
    terminalBuckets: tabs.next
  }
  const patch: Partial<AppState> = {}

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
    if (localGroupIdMap.size > 0 && layoutValues.unifiedBuckets?.[newWorktreeId]) {
      layoutValues.unifiedBuckets = replaceTabBuckets(layoutValues.unifiedBuckets, [
        [
          newWorktreeId,
          layoutValues.unifiedBuckets[newWorktreeId].map((tab) => {
            const nextGroupId = localGroupIdMap.get(tab.groupId)
            return nextGroupId ? { ...tab, groupId: nextGroupId } : tab
          })
        ]
      ])
    }
    layoutValues.groups = replaceRecordEntries(s.groupsByWorktree, [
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
    layoutValues.layout = replaceRecordEntries(s.layoutByWorktree, [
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
    layoutValues.activeGroup = replaceRecordEntries(s.activeGroupIdByWorktree, [
      [oldWorktreeId, pickActiveId(prevActive, remoteGroupIds, remoteGroups[0]?.id ?? null)],
      ...(localActive ? [[newWorktreeId, localActive] as const] : [])
    ])
  }
  if (unified.localTabs.length > 0) {
    const localTabIds = new Set(unified.localTabs.map((tab) => tab.id))
    layoutValues.activeTerminalTab = partitionActiveByItems(
      s.activeTabIdByWorktree,
      oldWorktreeId,
      newWorktreeId,
      tabs.remoteTabs,
      tabs.localTabs
    )
    layoutValues.tabOrder = partitionTabOrder(
      s.tabBarOrderByWorktree,
      oldWorktreeId,
      newWorktreeId,
      remoteTabIds,
      localTabIds
    )
    layoutValues.activeTabKinds = copyWorktreeEntry(
      s.activeTabTypeByWorktree,
      oldWorktreeId,
      newWorktreeId
    )
    const nextDefaults = copyWorktreeEntry(
      s.defaultTerminalTabsAppliedByWorktreeId,
      oldWorktreeId,
      newWorktreeId
    )
    if (nextDefaults) {
      patch.defaultTerminalTabsAppliedByWorktreeId = nextDefaults
    }
    const nextMarks = partitionSplitLandingMarks(
      s.splitLandingGroupIds,
      oldWorktreeId,
      newWorktreeId,
      localGroupIdMap,
      localGroupIds,
      remoteGroupIds
    )
    if (nextMarks) {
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
    layoutValues.browserBuckets = partitionRecordEntry(
      s.browserTabsByWorktree,
      oldWorktreeId,
      newWorktreeId,
      remoteBrowsers.length > 0 ? remoteBrowsers : undefined,
      localBrowsers
    )
    layoutValues.activeBrowser = partitionActiveByItems(
      s.activeBrowserTabIdByWorktree,
      oldWorktreeId,
      newWorktreeId,
      remoteBrowsers,
      localBrowsers
    )
  }

  const matchesOldBrowserPage = (page: BrowserPage) =>
    browserWorktreeRefMatches(page, oldWorktreeId)
  const nextBrowserPages = remapLocalBrowserPageRecord(
    s.browserPagesByWorkspace,
    localBrowserIds,
    matchesOldBrowserPage,
    remapBrowser
  )
  if (nextBrowserPages) {
    patch.browserPagesByWorkspace = nextBrowserPages
  }
  const nextClosedBrowserPages = remapLocalBrowserPageRecord(
    s.recentlyClosedBrowserPagesByWorkspace,
    localBrowserIds,
    matchesOldBrowserPage,
    remapBrowser
  )
  if (nextClosedBrowserPages) {
    patch.recentlyClosedBrowserPagesByWorkspace = nextClosedBrowserPages
  }

  const openFiles = s.openFiles ?? []
  const shouldMoveFile = (file: (typeof openFiles)[number]) =>
    file.worktreeId === oldWorktreeId &&
    !remoteEditorEntityIds.has(file.id) &&
    !file.runtimeEnvironmentId
  const localFiles = openFiles.filter(shouldMoveFile)
  if (localFiles.length > 0) {
    layoutValues.files = openFiles.map((file) =>
      shouldMoveFile(file) ? { ...file, worktreeId: newWorktreeId } : file
    )
    const remoteFiles = openFiles.filter(
      (file) => file.worktreeId === oldWorktreeId && !shouldMoveFile(file)
    )
    layoutValues.activeFile = partitionActiveByItems(
      s.activeFileIdByWorktree,
      oldWorktreeId,
      newWorktreeId,
      remoteFiles,
      localFiles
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

  const lastVisited = rekeyHostQualifiedEntries(
    s.lastVisitedAtByWorktreeId,
    oldWorktreeId,
    newWorktreeId,
    LOCAL_EXECUTION_HOST_ID
  )
  if (lastVisited !== s.lastVisitedAtByWorktreeId) {
    patch.lastVisitedAtByWorktreeId = lastVisited
  }
  const copyPreference = <K extends keyof typeof COPIED_PREFERENCES>(key: K): void => {
    const current: Record<string, unknown> | undefined = s[key]
    const next = copyWorktreeEntry(current, oldWorktreeId, newWorktreeId)
    if (next) {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the copied entry comes from this same record.
      patch[key] = next as AppState[K]
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Object.keys of a literal typed with exactly these keys.
  for (const key of Object.keys(COPIED_PREFERENCES) as (keyof typeof COPIED_PREFERENCES)[]) {
    copyPreference(key)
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

  return {
    ...renameWorktreeLayoutKeys(s, oldWorktreeId, newWorktreeId, remapBrowser, layoutValues),
    ...renameWorkspaceUnreadState(s, oldWorktreeId, newWorktreeId, LOCAL_EXECUTION_HOST_ID),
    ...renameNavHistory(s, oldWorktreeId, newWorktreeId, LOCAL_EXECUTION_HOST_ID),
    ...renameStrandedDrafts(s, oldWorktreeId, newWorktreeId),
    ...patch
  }
}
