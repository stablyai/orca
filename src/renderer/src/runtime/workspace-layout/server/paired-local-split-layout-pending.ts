// In-memory per-window host capability, pending local tab placement, and split-group reservation state.

import type { GlobalSettings } from '#shared/settings/global-settings-types'
import { LAYOUT_EDITOR_LIFECYCLE_TARGETS_CAPABILITY } from '#shared/workspace-layout/published-layout/layout-intents-capability'
import { isSeparatePairedSplitLayoutWorkspace } from '#shared/workspace-layout/tab-groups/paired-local-split-layout'
import type { PairedLocalPendingTabPlacement } from '#shared/workspace-layout/tab-groups/paired-local-split-layout-placement'
import { readCachedRuntimeEnvironmentCapability } from '../../rpc/compatibility/runtime-compatibility-cache'
import { serverLayoutApplyRoute } from './server-layout-apply-routes'

const MAX_PENDING_TAB_GROUPS = 200
const hostSeparateSplitSupportByEnv = new Map<string, boolean>()
const pendingTabPlacementsByWorkspace = new Map<
  string,
  Map<string, PairedLocalPendingTabPlacement>
>()
const pendingLocalSplitGroupsByWorkspace = new Map<string, Set<string>>()

/** Record whether a paired server supports explicit editor-lifecycle targets for separate splits. */
export function setPairedLocalSplitLayoutHostSupported(
  environmentId: string,
  supported: boolean
): void {
  const trimmed = environmentId.trim()
  if (!trimmed) {
    return
  }
  hostSeparateSplitSupportByEnv.set(trimmed, supported)
}

/** Drop host-support entries for environments no longer present in active runtime statuses. */
export function prunePairedLocalSplitLayoutHostSupport(
  activeEnvironmentIds: ReadonlySet<string>
): void {
  for (const key of hostSeparateSplitSupportByEnv.keys()) {
    if (!activeEnvironmentIds.has(key)) {
      hostSeparateSplitSupportByEnv.delete(key)
    }
  }
}

/** Fail closed: older or unverified paired hosts without layout.editorLifecycleTargets.v1 stay shared. */
export function isPairedLocalSplitLayoutHostSupported(
  environmentId: string | null | undefined,
  worktreeId?: string
): boolean {
  const trimmed = environmentId?.trim() ?? ''
  if (!trimmed) {
    return false
  }
  if (worktreeId !== undefined) {
    const route = serverLayoutApplyRoute(trimmed, worktreeId)
    if (route?.supportsExplicitEditorLifecycleTargets !== undefined) {
      return route.supportsExplicitEditorLifecycleTargets
    }
  }
  if (hostSeparateSplitSupportByEnv.has(trimmed)) {
    return hostSeparateSplitSupportByEnv.get(trimmed) === true
  }
  return (
    readCachedRuntimeEnvironmentCapability(trimmed, LAYOUT_EDITOR_LIFECYCLE_TARGETS_CAPABILITY) ===
    true
  )
}

/** True only when the user enabled separate paired splits AND this paired host advertises support. */
export function isSeparatePairedSplitLayoutActiveForHost(
  settings: Partial<Pick<GlobalSettings, 'keepPairedSplitLayoutSeparate'>> | null | undefined,
  environmentId: string | null | undefined,
  worktreeId?: string
): boolean {
  return (
    isSeparatePairedSplitLayoutWorkspace(settings, environmentId, worktreeId) &&
    isPairedLocalSplitLayoutHostSupported(environmentId, worktreeId)
  )
}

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
  const trimmed = environmentId.trim()
  if (trimmed) {
    hostSeparateSplitSupportByEnv.delete(trimmed)
  }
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
  hostSeparateSplitSupportByEnv.clear()
  pendingTabPlacementsByWorkspace.clear()
  pendingLocalSplitGroupsByWorkspace.clear()
}
