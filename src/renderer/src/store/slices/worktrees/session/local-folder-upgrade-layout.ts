import type {
  TabGroup,
  TabGroupLayoutNode
} from '../../../../../../shared/workspace-layout/tab-groups/tab-types'
import { replaceTabBuckets } from '../../../record-transitions/keyed-record-transitions'

export function pickActiveId(
  prev: string | null | undefined,
  retainedIds: ReadonlySet<string>,
  fallbackId: string | null
): string | null {
  return prev && retainedIds.has(prev) ? prev : fallbackId
}

export function partitionGroup(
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

export function pruneAndRemapLayoutForGroups(
  node: TabGroupLayoutNode | undefined,
  retainedGroupIds: ReadonlySet<string>,
  remapGroupId?: ReadonlyMap<string, string>
): TabGroupLayoutNode | null {
  if (!node) {
    return null
  }
  if (node.type === 'leaf') {
    if (!retainedGroupIds.has(node.groupId)) {
      return null
    }
    const nextGroupId = remapGroupId?.get(node.groupId)
    return nextGroupId && nextGroupId !== node.groupId ? { ...node, groupId: nextGroupId } : node
  }
  const first = pruneAndRemapLayoutForGroups(node.first, retainedGroupIds, remapGroupId)
  const second = pruneAndRemapLayoutForGroups(node.second, retainedGroupIds, remapGroupId)
  if (first && second) {
    return first === node.first && second === node.second ? node : { ...node, first, second }
  }
  return first ?? second
}

export function mintUniqueGroupId(baseId: string, usedIds: Set<string>): string {
  let candidate = `${baseId}:local`
  let suffix = 2
  while (usedIds.has(candidate)) {
    candidate = `${baseId}:local:${suffix++}`
  }
  usedIds.add(candidate)
  return candidate
}

export function partitionTabBuckets<T extends { id: string; worktreeId: string }>(
  map: Record<string, T[]>,
  oldWorktreeId: string,
  newWorktreeId: string,
  isRemote: (tab: T) => boolean
): { next: Record<string, T[]> | undefined; remoteTabs: T[]; localTabs: T[] } {
  const existing = map[oldWorktreeId] ?? []
  if (!(oldWorktreeId in map)) {
    return { next: undefined, remoteTabs: existing, localTabs: [] }
  }
  const localTabs = existing
    .filter((tab) => !isRemote(tab))
    .map((tab) => ({ ...tab, worktreeId: newWorktreeId }))
  if (localTabs.length === 0) {
    return { next: undefined, remoteTabs: existing, localTabs }
  }
  const remoteTabs = existing.filter(isRemote)
  const next = replaceTabBuckets(map, [
    [oldWorktreeId, remoteTabs.length > 0 ? remoteTabs : null],
    [newWorktreeId, localTabs]
  ])
  return { next, remoteTabs, localTabs }
}

export function partitionRecordEntry<T>(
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

export function partitionActiveByItems(
  map: Record<string, string | null> | undefined,
  oldWorktreeId: string,
  newWorktreeId: string,
  remoteItems: readonly { id: string }[],
  localItems: readonly { id: string }[]
): Record<string, string | null> | undefined {
  const prev = map?.[oldWorktreeId]
  return partitionRecordEntry(
    map,
    oldWorktreeId,
    newWorktreeId,
    remoteItems.length > 0
      ? pickActiveId(prev, new Set(remoteItems.map((i) => i.id)), remoteItems[0]?.id ?? null)
      : undefined,
    localItems.length > 0
      ? pickActiveId(prev, new Set(localItems.map((i) => i.id)), localItems[0]?.id ?? null)
      : undefined
  )
}

export function partitionTabOrder(
  map: Record<string, string[]> | undefined,
  oldWorktreeId: string,
  newWorktreeId: string,
  remoteTabIds: ReadonlySet<string>,
  localTabIds: ReadonlySet<string>
): Record<string, string[]> | undefined {
  const prevOrder = map?.[oldWorktreeId]
  if (!prevOrder) {
    return undefined
  }
  const remoteOrder = prevOrder.filter((id) => remoteTabIds.has(id))
  const localOrder = prevOrder.filter((id) => localTabIds.has(id))
  return partitionRecordEntry(
    map,
    oldWorktreeId,
    newWorktreeId,
    remoteOrder.length > 0 ? remoteOrder : undefined,
    localOrder.length > 0 ? localOrder : undefined
  )
}

export function copyWorktreeEntry<T>(
  map: Record<string, T> | undefined,
  oldWorktreeId: string,
  newWorktreeId: string
): Record<string, T> | undefined {
  return map && oldWorktreeId in map ? { ...map, [newWorktreeId]: map[oldWorktreeId] } : undefined
}

export function partitionHostGroups(
  allGroupsByWorktree: Record<string, TabGroup[]>,
  oldWorktreeId: string,
  newWorktreeId: string,
  remoteTabIds: ReadonlySet<string>,
  hasRemoteTabs: boolean
): {
  remoteGroups: TabGroup[]
  localGroups: TabGroup[]
  localGroupIdMap: Map<string, string>
  originalLocalGroupIds: Set<string>
} {
  const existingGroups = allGroupsByWorktree[oldWorktreeId] ?? []
  const filterHostGroups = (keep: (id: string) => boolean, targetId: string, hasTabs: boolean) =>
    existingGroups
      .map((group) => partitionGroup(group, keep, targetId))
      .filter((group) => group.tabOrder.length > 0 || (hasTabs && existingGroups.length === 1))
  const remoteGroups = filterHostGroups((id) => remoteTabIds.has(id), oldWorktreeId, hasRemoteTabs)
  const remoteIds = new Set(remoteGroups.map((group) => group.id))
  const usedGroupIds = new Set(
    Object.values(allGroupsByWorktree).flatMap((groups) => groups.map((group) => group.id))
  )
  const localGroupIdMap = new Map<string, string>()
  const originalLocalGroupIds = new Set<string>()
  const localGroups = filterHostGroups((id) => !remoteTabIds.has(id), newWorktreeId, true).map(
    (group) => {
      originalLocalGroupIds.add(group.id)
      if (!remoteIds.has(group.id)) {
        return group
      }
      const nextId = mintUniqueGroupId(group.id, usedGroupIds)
      localGroupIdMap.set(group.id, nextId)
      return { ...group, id: nextId }
    }
  )
  return { remoteGroups, localGroups, localGroupIdMap, originalLocalGroupIds }
}

export function partitionSplitLandingMarks(
  splitMarks: Record<string, string> | undefined,
  oldWorktreeId: string,
  newWorktreeId: string,
  localGroupIdMap: ReadonlyMap<string, string>,
  localGroupIds: ReadonlySet<string>,
  remoteGroupIds: ReadonlySet<string>
): Record<string, string> | undefined {
  if (!splitMarks || !Object.values(splitMarks).includes(oldWorktreeId)) {
    return undefined
  }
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
  return nextMarks
}

export function remapLocalBrowserPageRecord<T>(
  record: Record<string, T[]> | undefined,
  localBrowserIds: ReadonlySet<string>,
  matches: (page: T) => boolean,
  remap: (page: T) => T
): Record<string, T[]> | undefined {
  if (!record) {
    return undefined
  }
  let changed = false
  const next = Object.fromEntries(
    Object.entries(record).map(([workspaceId, pages]) => {
      if (!localBrowserIds.has(workspaceId) || !pages.some(matches)) {
        return [workspaceId, pages]
      }
      changed = true
      return [workspaceId, pages.map(remap)]
    })
  )
  return changed ? next : undefined
}
