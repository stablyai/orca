import type { AppState } from '../../types'
import type { BrowserWorkspace } from '../../../../../shared/browser/workspaces/browser-workspace-types'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import type {
  TabGroup,
  TabGroupLayoutNode
} from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import {
  replaceRecordEntries,
  replaceTabBuckets
} from '../../record-transitions/keyed-record-transitions'

function isRemoteHost(executionHostId: string | undefined): boolean {
  return Boolean(executionHostId && executionHostId !== LOCAL_EXECUTION_HOST_ID)
}

function pickActiveId(
  prev: string | null | undefined,
  retainedIds: ReadonlySet<string>,
  fallbackId: string | null
): string | null {
  return prev && retainedIds.has(prev) ? prev : fallbackId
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

function pruneLayoutForGroups(
  node: TabGroupLayoutNode | undefined,
  retainedGroupIds: ReadonlySet<string>
): TabGroupLayoutNode | null {
  if (!node) {
    return null
  }
  if (node.type === 'leaf') {
    return retainedGroupIds.has(node.groupId) ? node : null
  }
  const first = pruneLayoutForGroups(node.first, retainedGroupIds)
  const second = pruneLayoutForGroups(node.second, retainedGroupIds)
  if (first && second) {
    return first === node.first && second === node.second ? node : { ...node, first, second }
  }
  return first ?? second
}

function partitionTabBuckets<T extends { id: string; worktreeId: string }>(
  map: Record<string, T[]>,
  oldWorktreeId: string,
  newWorktreeId: string,
  isRemote: (tab: T) => boolean
): { next: Record<string, T[]> | undefined; remoteTabs: T[]; localTabs: T[] } {
  const existing = map[oldWorktreeId] ?? []
  const remoteTabs = existing.filter(isRemote)
  const localTabs = existing
    .filter((tab) => !isRemote(tab))
    .map((tab) => ({ ...tab, worktreeId: newWorktreeId }))
  if (!(oldWorktreeId in map)) {
    return { next: undefined, remoteTabs, localTabs }
  }
  const next = replaceTabBuckets(map, [
    [oldWorktreeId, remoteTabs.length > 0 ? remoteTabs : null],
    ...(localTabs.length > 0 ? [[newWorktreeId, localTabs] as const] : [])
  ])
  return { next, remoteTabs, localTabs }
}

function partitionRecordEntry<T>(
  map: Record<string, T> | undefined,
  oldWorktreeId: string,
  newWorktreeId: string,
  remoteValue: T | undefined,
  localValue: T | undefined
): Record<string, T> | undefined {
  if (!map || !(oldWorktreeId in map)) {
    return undefined
  }
  const next = { ...map }
  if (remoteValue !== undefined) {
    next[oldWorktreeId] = remoteValue
  } else {
    delete next[oldWorktreeId]
  }
  if (localValue !== undefined) {
    next[newWorktreeId] = localValue
  }
  return next
}

/** Partitions tabs, groups, split layouts, and browser workspaces by execution host across worktree ids. */
export function partitionHostLayoutState(
  s: AppState,
  oldWorktreeId: string,
  newWorktreeId: string,
  renameBrowserWorkspace: (workspace: BrowserWorkspace) => BrowserWorkspace
) {
  const unified = partitionTabBuckets(
    s.unifiedTabsByWorktree,
    oldWorktreeId,
    newWorktreeId,
    (tab) => isRemoteHost(tab.executionHostId)
  )
  const remoteTabIds = new Set(unified.remoteTabs.map((tab) => tab.id))
  const remoteBrowserIds = new Set(
    unified.remoteTabs.filter((tab) => tab.contentType === 'browser').map((tab) => tab.entityId)
  )
  const tabs = partitionTabBuckets(s.tabsByWorktree, oldWorktreeId, newWorktreeId, (tab) =>
    remoteTabIds.has(tab.id)
  )

  let remoteGroups: TabGroup[] = []
  let localGroups: TabGroup[] = []
  let nextGroups: AppState['groupsByWorktree'] | undefined
  if (oldWorktreeId in s.groupsByWorktree) {
    const existingGroups = s.groupsByWorktree[oldWorktreeId] ?? []
    const filterHostGroups = (keep: (id: string) => boolean, targetId: string, hasTabs: boolean) =>
      existingGroups
        .map((group) => partitionGroup(group, keep, targetId))
        .filter((group) => group.tabOrder.length > 0 || (hasTabs && existingGroups.length === 1))
    remoteGroups = filterHostGroups(
      (id) => remoteTabIds.has(id),
      oldWorktreeId,
      unified.remoteTabs.length > 0
    )
    localGroups = filterHostGroups(
      (id) => !remoteTabIds.has(id),
      newWorktreeId,
      unified.localTabs.length > 0
    )
    nextGroups = replaceRecordEntries(s.groupsByWorktree, [
      [oldWorktreeId, remoteGroups.length > 0 ? remoteGroups : null],
      ...(localGroups.length > 0 ? [[newWorktreeId, localGroups] as const] : [])
    ])
  }

  const remoteGroupIds = new Set(remoteGroups.map((group) => group.id))
  const localGroupIds = new Set(localGroups.map((group) => group.id))
  let nextLayout: AppState['layoutByWorktree'] | undefined
  if (oldWorktreeId in s.layoutByWorktree) {
    const existingLayout = s.layoutByWorktree[oldWorktreeId]
    const localLayout = pruneLayoutForGroups(existingLayout, localGroupIds)
    nextLayout = replaceRecordEntries(s.layoutByWorktree, [
      [oldWorktreeId, pruneLayoutForGroups(existingLayout, remoteGroupIds)],
      ...(localLayout ? [[newWorktreeId, localLayout] as const] : [])
    ])
  }

  let nextActiveGroup: AppState['activeGroupIdByWorktree'] | undefined
  if (oldWorktreeId in s.activeGroupIdByWorktree) {
    const prevActive = s.activeGroupIdByWorktree[oldWorktreeId]
    const localActive = pickActiveId(prevActive, localGroupIds, localGroups[0]?.id ?? null)
    nextActiveGroup = replaceRecordEntries(s.activeGroupIdByWorktree, [
      [oldWorktreeId, pickActiveId(prevActive, remoteGroupIds, remoteGroups[0]?.id ?? null)],
      ...(localActive ? [[newWorktreeId, localActive] as const] : [])
    ])
  }

  const existingBrowsers = s.browserTabsByWorktree?.[oldWorktreeId] ?? []
  const remoteBrowsers = existingBrowsers.filter((ws) => remoteBrowserIds.has(ws.id))
  const localBrowsers = existingBrowsers
    .filter((ws) => !remoteBrowserIds.has(ws.id))
    .map(renameBrowserWorkspace)
  const localBrowserIds = new Set(localBrowsers.map((ws) => ws.id))
  const prevActiveBrowser = s.activeBrowserTabIdByWorktree?.[oldWorktreeId]

  return {
    remoteTabIds,
    nextUnified: unified.next,
    nextTabs: tabs.next,
    nextGroups,
    nextLayout,
    nextActiveGroup,
    nextBrowsers: partitionRecordEntry(
      s.browserTabsByWorktree,
      oldWorktreeId,
      newWorktreeId,
      remoteBrowsers.length > 0 ? remoteBrowsers : undefined,
      localBrowsers.length > 0 ? localBrowsers : undefined
    ),
    nextActiveBrowsers: partitionRecordEntry(
      s.activeBrowserTabIdByWorktree,
      oldWorktreeId,
      newWorktreeId,
      remoteBrowsers.length > 0
        ? pickActiveId(prevActiveBrowser, remoteBrowserIds, remoteBrowsers[0]?.id ?? null)
        : undefined,
      localBrowsers.length > 0
        ? pickActiveId(prevActiveBrowser, localBrowserIds, localBrowsers[0]?.id ?? null)
        : undefined
    )
  }
}
