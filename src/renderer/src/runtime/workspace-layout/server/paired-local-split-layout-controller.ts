// Renderer coordinator for opt-in per-device split layouts on paired-server workspaces.

import { toRuntimeExecutionHostId } from '#shared/execution-host/execution-host'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import { sameJson } from '#shared/workspace-layout/persistence/workspace-layout-load-report'
import type { DesktopLayoutView } from '#shared/workspace-layout/persistence/workspace-layout-beside'
import type { PublishedWorkspaceLayout } from '#shared/workspace-layout/published-layout/workspace-layout-published'
import {
  isSeparatePairedSplitLayoutWorkspace,
  mergeLocalSplitViewSelection,
  reconcilePublishedLayoutWithLocalSplitLayout,
  relocateTabInLocalSplitLayout
} from '#shared/workspace-layout/tab-groups/paired-local-split-layout'
import {
  hydratePairedLocalSplitGroups,
  snapshotLocalSplitLayoutFromGroups,
  type PairedLocalSplitLayout
} from '#shared/workspace-layout/tab-groups/paired-local-split-layout-codec'
import { createPairedLocalSplitLayoutStore } from '#shared/workspace-layout/tab-groups/paired-local-split-layout-storage'
import type {
  Tab,
  TabGroup,
  TabGroupLayoutNode
} from '#shared/workspace-layout/tab-groups/tab-types'
import { runtimeEnvironmentIdOrLocalUnlessTwin } from '@/lib/workspace/ownership/worktree-runtime-owner'
import type { WorktreeRuntimeOwnerState } from '@/lib/workspace/ownership/worktree-runtime-owner-state'
import type { HeldDrawnTabs } from '@/store/workspace-layout/frames/workspace-layout-frame-held-tabs'
import { isDrawnTabHeld } from '../intents/layout-owner-drawn-tab-holds'

export const pairedLocalSplitLayoutStore = createPairedLocalSplitLayoutStore()

const MAX_PENDING_TAB_GROUPS = 200
const pendingTabGroupsByWorkspace = new Map<string, Map<string, string>>()
const pendingLocalSplitGroupsByWorkspace = new Map<string, Set<string>>()

function pendingKey(environmentId: string, worktreeId: string): string {
  return `${environmentId}\0${worktreeId}`
}

/** Remember which local split group a locally initiated remote tab open targeted. */
export function recordPairedLocalPendingTabGroup(
  environmentId: string,
  worktreeId: string,
  tabId: string | null | undefined,
  groupId: string | null | undefined
): void {
  if (!tabId || !groupId) {
    return
  }
  const key = pendingKey(environmentId, worktreeId)
  let byTab = pendingTabGroupsByWorkspace.get(key)
  if (!byTab) {
    byTab = new Map()
    pendingTabGroupsByWorkspace.set(key, byTab)
  }
  byTab.delete(tabId)
  byTab.set(tabId, groupId)
  while (byTab.size > MAX_PENDING_TAB_GROUPS) {
    const oldest = byTab.keys().next().value
    if (oldest === undefined) {
      break
    }
    byTab.delete(oldest)
  }
}

/** Forget a pending tab-group target (e.g. when a server open command is refused). */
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
  const byTab = pendingTabGroupsByWorkspace.get(key)
  if (!byTab) {
    return
  }
  if (expectedGroupId !== undefined && byTab.get(tabId) !== expectedGroupId) {
    return
  }
  byTab.delete(tabId)
  if (byTab.size === 0) {
    pendingTabGroupsByWorkspace.delete(key)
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
): ReadonlyMap<string, string> | undefined {
  return pendingTabGroupsByWorkspace.get(pendingKey(environmentId, worktreeId))
}

function consumeMatchedPendingTabGroups(
  environmentId: string,
  worktreeId: string,
  presentTabIds: ReadonlySet<string>
): void {
  const key = pendingKey(environmentId, worktreeId)
  const byTab = pendingTabGroupsByWorkspace.get(key)
  if (!byTab) {
    return
  }
  for (const tabId of byTab.keys()) {
    if (presentTabIds.has(tabId)) {
      byTab.delete(tabId)
    }
  }
  if (byTab.size === 0) {
    pendingTabGroupsByWorkspace.delete(key)
  }
}

export type LocalSplitStoreSlice = {
  settings?: Partial<Pick<GlobalSettings, 'keepPairedSplitLayoutSeparate'>> | null
  groupsByWorktree: Record<string, TabGroup[]>
  layoutByWorktree?: Record<string, TabGroupLayoutNode>
  activeGroupIdByWorktree: Record<string, string>
  unifiedTabsByWorktree?: Record<string, Tab[]>
}

function sameLocalSplitStructure(
  existing: PairedLocalSplitLayout | null,
  next: PairedLocalSplitLayout
): boolean {
  if (!existing) {
    return false
  }
  return (
    existing.activeGroupId === next.activeGroupId &&
    sameJson(existing.groups, next.groups) &&
    sameJson(existing.groupLayout ?? null, next.groupLayout ?? null)
  )
}

/** Persist the renderer's current displayed split layout for one paired workspace. */
export function capturePairedLocalSplitLayoutFromState(
  environmentId: string,
  worktreeId: string,
  state: Pick<
    LocalSplitStoreSlice,
    'groupsByWorktree' | 'layoutByWorktree' | 'activeGroupIdByWorktree'
  >
): void {
  const groups = state.groupsByWorktree[worktreeId]
  if (!groups || groups.length === 0) {
    return
  }
  const hostId = toRuntimeExecutionHostId(environmentId)
  const snapshot = snapshotLocalSplitLayoutFromGroups(
    groups,
    state.layoutByWorktree?.[worktreeId],
    state.activeGroupIdByWorktree[worktreeId]
  )
  const existing = pairedLocalSplitLayoutStore.get(hostId, worktreeId)
  if (!sameLocalSplitStructure(existing, snapshot)) {
    pairedLocalSplitLayoutStore.set(hostId, worktreeId, snapshot)
  }
}

/** Capture if `worktreeId` currently belongs to a paired server with separate split layout enabled. */
export function capturePairedLocalSplitLayoutIfSeparate(
  state: WorktreeRuntimeOwnerState &
    Pick<LocalSplitStoreSlice, 'groupsByWorktree' | 'layoutByWorktree' | 'activeGroupIdByWorktree'>,
  worktreeId: string
): void {
  const environmentId = runtimeEnvironmentIdOrLocalUnlessTwin(state, worktreeId)
  if (isSeparatePairedSplitLayoutWorkspace(state.settings, environmentId, worktreeId)) {
    capturePairedLocalSplitLayoutFromState(environmentId!, worktreeId, state)
  }
}

const DEFAULT_HELD_TABS: Pick<HeldDrawnTabs, 'isTabHeld'> = {
  isTabHeld: isDrawnTabHeld
}

function collectReservedLocalSplitGroupIds(options: {
  environmentId: string
  worktreeId: string
  drawnGroups: readonly TabGroup[]
  drawnTabs: readonly Tab[]
  existing: PairedLocalSplitLayout | null
  remoteTabIds: ReadonlySet<string>
  held: Pick<HeldDrawnTabs, 'isTabHeld'>
}): Set<string> {
  const { environmentId, worktreeId, drawnGroups, drawnTabs, existing, remoteTabIds, held } =
    options
  const entityByTabId = new Map<string, string>()
  for (const tab of drawnTabs) {
    entityByTabId.set(tab.id, tab.entityId)
  }
  const isHeldUnpublished = (tabId: string): boolean => {
    if (remoteTabIds.has(tabId)) {
      return false
    }
    if (held.isTabHeld(worktreeId, tabId)) {
      return true
    }
    const entityId = entityByTabId.get(tabId)
    return entityId !== undefined && held.isTabHeld(worktreeId, entityId)
  }

  const reserved = new Set<string>()
  const remembered = new Set<string>()
  const rememberHeldGroup = (tabId: string, groupId: string): void => {
    if (remembered.has(tabId)) {
      return
    }
    remembered.add(tabId)
    recordPairedLocalPendingTabGroup(environmentId, worktreeId, tabId, groupId)
    const entityId = entityByTabId.get(tabId)
    if (entityId && entityId !== tabId) {
      recordPairedLocalPendingTabGroup(environmentId, worktreeId, entityId, groupId)
    }
  }

  const pendingSplits = pendingLocalSplitGroupsByWorkspace.get(
    pendingKey(environmentId, worktreeId)
  )
  if (pendingSplits) {
    for (const groupId of pendingSplits) {
      reserved.add(groupId)
    }
  }
  for (const group of drawnGroups) {
    if (group.tabOrder.length === 0 || held.isTabHeld(worktreeId, group.id)) {
      reserved.add(group.id)
    }
    for (const tabId of group.tabOrder) {
      if (isHeldUnpublished(tabId)) {
        reserved.add(group.id)
        rememberHeldGroup(tabId, group.id)
      }
    }
  }
  for (const group of existing?.groups ?? []) {
    if (held.isTabHeld(worktreeId, group.id)) {
      reserved.add(group.id)
    }
    for (const tabId of group.tabIds) {
      if (isHeldUnpublished(tabId)) {
        reserved.add(group.id)
        rememberHeldGroup(tabId, group.id)
      }
    }
  }
  return reserved
}

/** Project one server-published workspace layout onto this computer's local split layout. */
export function projectPairedServerLayoutWithLocalSplits(
  environmentId: string,
  worktreeId: string,
  state: LocalSplitStoreSlice,
  remoteLayout: PublishedWorkspaceLayout,
  view: DesktopLayoutView,
  held: Pick<HeldDrawnTabs, 'isTabHeld'> = DEFAULT_HELD_TABS
): { layout: PublishedWorkspaceLayout; view: DesktopLayoutView } {
  if (!isSeparatePairedSplitLayoutWorkspace(state.settings, environmentId, worktreeId)) {
    return { layout: remoteLayout, view }
  }
  const hostId = toRuntimeExecutionHostId(environmentId)
  const existing = pairedLocalSplitLayoutStore.get(hostId, worktreeId)
  const remoteTabIds = new Set(remoteLayout.tabs.map((tab) => tab.id))
  const reservedEmptyGroupIds = collectReservedLocalSplitGroupIds({
    environmentId,
    worktreeId,
    drawnGroups: state.groupsByWorktree[worktreeId] ?? [],
    drawnTabs: state.unifiedTabsByWorktree?.[worktreeId] ?? [],
    existing,
    remoteTabIds,
    held
  })
  const preferredGroupIdByTabId = peekPairedLocalPendingTabGroups(environmentId, worktreeId)
  const { layout, reconciled } = reconcilePublishedLayoutWithLocalSplitLayout(
    remoteLayout,
    existing,
    {
      fallbackActiveGroupId: state.activeGroupIdByWorktree[worktreeId] ?? null,
      reservedEmptyGroupIds,
      preferredGroupIdByTabId
    }
  )
  consumeMatchedPendingTabGroups(environmentId, worktreeId, remoteTabIds)

  if (reconciled.groups.length > 0) {
    const nextPersisted: PairedLocalSplitLayout = {
      groups: reconciled.groups,
      ...(reconciled.groupLayout ? { groupLayout: reconciled.groupLayout } : {}),
      activeGroupId: reconciled.activeGroupId,
      updatedAt: Date.now()
    }
    if (!sameLocalSplitStructure(existing, nextPersisted)) {
      pairedLocalSplitLayoutStore.set(hostId, worktreeId, nextPersisted)
    }
  } else if (existing) {
    pairedLocalSplitLayoutStore.removeWorkspace(hostId, worktreeId)
  }

  return {
    layout,
    view: mergeLocalSplitViewSelection(view, worktreeId, reconciled)
  }
}

/**
 * Apply a requested local target group after a server reply whose answering frame may already
 * have projected the minted tab into the local active group. Relocates the tab immediately when
 * already placed; otherwise records a pending target for the upcoming frame.
 */
export function applyPairedLocalTabTargetAfterReply(options: {
  environmentId: string
  worktreeId: string
  tabId: string
  targetGroupId: string
  targetIndex?: number
  activate?: boolean
  moveLocalTabToGroup?: (
    tabId: string,
    groupId: string,
    index?: number,
    activate?: boolean
  ) => boolean
  redraw?: () => void
}): boolean {
  const {
    environmentId,
    worktreeId,
    tabId,
    targetGroupId,
    targetIndex,
    activate = true,
    moveLocalTabToGroup,
    redraw
  } = options
  const hostId = toRuntimeExecutionHostId(environmentId)
  const existing = pairedLocalSplitLayoutStore.get(hostId, worktreeId)
  const relocated = relocateTabInLocalSplitLayout(
    existing,
    tabId,
    targetGroupId,
    targetIndex,
    undefined,
    { activate }
  )
  if (!relocated) {
    recordPairedLocalPendingTabGroup(environmentId, worktreeId, tabId, targetGroupId)
    return false
  }
  if (!sameLocalSplitStructure(existing, relocated)) {
    pairedLocalSplitLayoutStore.set(hostId, worktreeId, relocated)
  }
  const movedLocally = moveLocalTabToGroup?.(tabId, targetGroupId, targetIndex, activate) === true
  if (!movedLocally) {
    redraw?.()
  }
  return true
}

/** Synchronously move or reorder a frame-drawn tab into a local split group in the renderer store. */
export function movePairedLocalFrameTabToGroup(
  state: {
    groupsByWorktree: Record<string, TabGroup[]>
    moveUnifiedTabToGroup: (
      tabId: string,
      targetGroupId: string,
      opts?: { index?: number; activate?: boolean; recordInteraction?: boolean }
    ) => boolean
    reorderUnifiedTabs: (
      groupId: string,
      orderedTabIds: string[],
      opts?: { worktreeId?: string; recordInteraction?: boolean; layoutOwnerHandled?: boolean }
    ) => void
  },
  worktreeId: string,
  tabId: string,
  groupId: string,
  index?: number,
  activate = true
): boolean {
  if (
    state.moveUnifiedTabToGroup(tabId, groupId, {
      ...(index !== undefined ? { index } : {}),
      activate,
      recordInteraction: false
    })
  ) {
    return true
  }
  const group = state.groupsByWorktree[worktreeId]?.find((candidate) => candidate.id === groupId)
  if (!group || !group.tabOrder.includes(tabId)) {
    return false
  }
  if (index === undefined) {
    return !activate
  }
  const withoutTab = group.tabOrder.filter((id) => id !== tabId)
  const insertAt = Math.min(Math.max(index, 0), withoutTab.length)
  const nextOrder = [...withoutTab]
  nextOrder.splice(insertAt, 0, tabId)
  state.reorderUnifiedTabs(groupId, nextOrder, {
    worktreeId,
    recordInteraction: false,
    layoutOwnerHandled: true
  })
  return !activate || group.activeTabId === tabId
}

export function forgetPairedLocalSplitLayoutWorkspace(
  environmentId: string,
  worktreeId: string
): void {
  const key = pendingKey(environmentId, worktreeId)
  pendingTabGroupsByWorkspace.delete(key)
  pendingLocalSplitGroupsByWorkspace.delete(key)
  pairedLocalSplitLayoutStore.removeWorkspace(toRuntimeExecutionHostId(environmentId), worktreeId)
}

export function forgetPairedLocalSplitLayoutHost(environmentId: string): void {
  const prefix = `${environmentId}\0`
  for (const key of pendingTabGroupsByWorkspace.keys()) {
    if (key.startsWith(prefix)) {
      pendingTabGroupsByWorkspace.delete(key)
    }
  }
  for (const key of pendingLocalSplitGroupsByWorkspace.keys()) {
    if (key.startsWith(prefix)) {
      pendingLocalSplitGroupsByWorkspace.delete(key)
    }
  }
  pairedLocalSplitLayoutStore.removeHost(toRuntimeExecutionHostId(environmentId))
}

export function hydratedSeparateGroupsForMirror(
  environmentId: string,
  worktreeId: string
): { groups: TabGroup[]; layout: TabGroupLayoutNode | null; activeGroupId: string | null } | null {
  const saved = pairedLocalSplitLayoutStore.get(toRuntimeExecutionHostId(environmentId), worktreeId)
  if (!saved || saved.groups.length === 0) {
    return null
  }
  return hydratePairedLocalSplitGroups(saved, worktreeId)
}

export function resetPairedLocalSplitLayoutStateForTests(): void {
  pendingTabGroupsByWorkspace.clear()
  pendingLocalSplitGroupsByWorkspace.clear()
  pairedLocalSplitLayoutStore.clear()
}
