// In-memory per-window pending local tab placement and split-group reservation state.

import type { PairedLocalPendingTabPlacement } from '#shared/workspace-layout/tab-groups/paired-local-split-layout-placement'

const MAX_PENDING_TAB_GROUPS = 200
const pendingTabPlacementsByWorkspace = new Map<
  string,
  Map<string, PairedLocalPendingTabPlacement>
>()
const pendingLocalSplitGroupsByWorkspace = new Map<string, Set<string>>()

function pendingKey(environmentId: string, worktreeId: string): string {
  return `${environmentId}\0${worktreeId}`
}

function hasPlacementDetails(placement: PairedLocalPendingTabPlacement): boolean {
  return (
    Boolean(placement.groupId) ||
    placement.afterTabId !== undefined ||
    placement.index !== undefined
  )
}

/** Remember requested local group, anchor tab, or index for a locally initiated remote tab open. */
export function recordPairedLocalPendingTabPlacement(
  environmentId: string,
  worktreeId: string,
  tabId: string | null | undefined,
  placement: PairedLocalPendingTabPlacement | null | undefined
): void {
  if (!tabId || !placement || !hasPlacementDetails(placement)) {
    return
  }
  const key = pendingKey(environmentId, worktreeId)
  let byTab = pendingTabPlacementsByWorkspace.get(key)
  if (!byTab) {
    byTab = new Map()
    pendingTabPlacementsByWorkspace.set(key, byTab)
  }
  byTab.delete(tabId)
  byTab.set(tabId, placement)
  while (byTab.size > MAX_PENDING_TAB_GROUPS) {
    const oldest = byTab.keys().next().value
    if (oldest === undefined) {
      break
    }
    byTab.delete(oldest)
  }
}

/** Convenience wrapper recording only a target local split group for a pending tab. */
export function recordPairedLocalPendingTabGroup(
  environmentId: string,
  worktreeId: string,
  tabId: string | null | undefined,
  groupId: string | null | undefined
): void {
  if (!tabId || !groupId) {
    return
  }
  recordPairedLocalPendingTabPlacement(environmentId, worktreeId, tabId, { groupId })
}

/** Forget a pending tab placement (e.g. when a server open command is refused). */
export function forgetPairedLocalPendingTabGroup(
  environmentId: string,
  worktreeId: string,
  tabId: string | null | undefined,
  expectedGroupId?: string
): void {
  if (!tabId) {
    return
  }
  const key = pendingKey(environmentId, worktreeId)
  const byTab = pendingTabPlacementsByWorkspace.get(key)
  if (!byTab) {
    return
  }
  if (expectedGroupId !== undefined && byTab.get(tabId)?.groupId !== expectedGroupId) {
    return
  }
  byTab.delete(tabId)
  if (byTab.size === 0) {
    pendingTabPlacementsByWorkspace.delete(key)
  }
}

/** Reserve an in-flight locally created split group across intervening server frames. */
export function recordPairedLocalPendingSplitGroup(
  environmentId: string,
  worktreeId: string,
  groupId: string | null | undefined
): void {
  if (!groupId) {
    return
  }
  const key = pendingKey(environmentId, worktreeId)
  let groups = pendingLocalSplitGroupsByWorkspace.get(key)
  if (!groups) {
    groups = new Set()
    pendingLocalSplitGroupsByWorkspace.set(key, groups)
  }
  groups.add(groupId)
}

/** Release an in-flight locally created split group reservation once the server answers. */
export function clearPairedLocalPendingSplitGroup(
  environmentId: string,
  worktreeId: string,
  groupId: string | null | undefined
): void {
  if (!groupId) {
    return
  }
  const key = pendingKey(environmentId, worktreeId)
  const groups = pendingLocalSplitGroupsByWorkspace.get(key)
  if (!groups) {
    return
  }
  groups.delete(groupId)
  if (groups.size === 0) {
    pendingLocalSplitGroupsByWorkspace.delete(key)
  }
}

export function peekPairedLocalPendingTabGroups(
  environmentId: string,
  worktreeId: string
): ReadonlyMap<string, PairedLocalPendingTabPlacement> | undefined {
  return pendingTabPlacementsByWorkspace.get(pendingKey(environmentId, worktreeId))
}

export function peekPairedLocalPendingSplitGroups(
  environmentId: string,
  worktreeId: string
): ReadonlySet<string> | undefined {
  return pendingLocalSplitGroupsByWorkspace.get(pendingKey(environmentId, worktreeId))
}

export function consumeMatchedPendingTabGroups(
  environmentId: string,
  worktreeId: string,
  presentTabIds: ReadonlySet<string>
): void {
  const key = pendingKey(environmentId, worktreeId)
  const byTab = pendingTabPlacementsByWorkspace.get(key)
  if (!byTab) {
    return
  }
  for (const tabId of byTab.keys()) {
    if (presentTabIds.has(tabId)) {
      byTab.delete(tabId)
    }
  }
  if (byTab.size === 0) {
    pendingTabPlacementsByWorkspace.delete(key)
  }
}

export function clearPairedLocalPendingStateForWorkspace(
  environmentId: string,
  worktreeId: string
): void {
  const key = pendingKey(environmentId, worktreeId)
  pendingTabPlacementsByWorkspace.delete(key)
  pendingLocalSplitGroupsByWorkspace.delete(key)
}

export function clearPairedLocalPendingStateForHost(environmentId: string): void {
  const prefix = `${environmentId}\0`
  for (const key of pendingTabPlacementsByWorkspace.keys()) {
    if (key.startsWith(prefix)) {
      pendingTabPlacementsByWorkspace.delete(key)
    }
  }
  for (const key of pendingLocalSplitGroupsByWorkspace.keys()) {
    if (key.startsWith(prefix)) {
      pendingLocalSplitGroupsByWorkspace.delete(key)
    }
  }
}

export function resetPairedLocalPendingStateForTests(): void {
  pendingTabPlacementsByWorkspace.clear()
  pendingLocalSplitGroupsByWorkspace.clear()
}
