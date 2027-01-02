// Renderer coordinator for opt-in per-device split layouts on paired-server workspaces.

import { toRuntimeExecutionHostId } from '#shared/execution-host/execution-host'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import { sameJson } from '#shared/workspace-layout/persistence/workspace-layout-load-report'
import type { DesktopLayoutView } from '#shared/workspace-layout/persistence/workspace-layout-beside'
import type { PublishedWorkspaceLayout } from '#shared/workspace-layout/published-layout/workspace-layout-published'
import type { WorkspaceLayoutRemovedReason } from '#shared/workspace-layout/published-layout/workspace-layout-record-types'
import {
  mergeLocalSplitViewSelection,
  reconcilePublishedLayoutWithLocalSplitLayout
} from '#shared/workspace-layout/tab-groups/paired-local-split-layout'
import {
  hydratePairedLocalSplitGroups,
  snapshotLocalSplitLayoutFromGroups,
  type PairedLocalSplitLayout
} from '#shared/workspace-layout/tab-groups/paired-local-split-layout-codec'
import { relocateTabInLocalSplitLayout } from '#shared/workspace-layout/tab-groups/paired-local-split-layout-placement'
import { createPairedLocalSplitLayoutStore } from '#shared/workspace-layout/tab-groups/paired-local-split-layout-storage'
import type {
  Tab,
  TabGroup,
  TabGroupLayoutNode
} from '#shared/workspace-layout/tab-groups/tab-types'
import type { GroupSide } from '#shared/workspace-layout/workspace-layout-command-types'
import type { ServerLayoutApplyRoute } from './server-layout-apply-routes'
import {
  hasWindowOwnershipSnapshotHydrated,
  isTabWindow,
  isWorkspaceOwnedByThisWindow
} from '@/lib/workspace/ownership/window-ownership-client'
import { runtimeEnvironmentIdOrLocalUnlessTwin } from '@/lib/workspace/ownership/worktree-runtime-owner'
import type { WorktreeRuntimeOwnerState } from '@/lib/workspace/ownership/worktree-runtime-owner-state'
import type { HeldDrawnTabs } from '@/store/workspace-layout/frames/workspace-layout-frame-held-tabs'
import { isDrawnTabHeld } from '../intents/layout-owner-drawn-tab-holds'
import {
  clearPairedLocalPendingStateForHost,
  clearPairedLocalPendingStateForWorkspace,
  consumeMatchedPendingTabGroups,
  isPairedLocalSplitLayoutHostSupported,
  isSeparatePairedSplitLayoutActiveForHost,
  peekPairedLocalPendingSplitGroups,
  peekPairedLocalPendingTabGroups,
  recordPairedLocalPendingTabGroup,
  recordPairedLocalPendingTabPlacement,
  resetPairedLocalPendingStateForTests
} from './paired-local-split-layout-pending'

export const pairedLocalSplitLayoutStore = createPairedLocalSplitLayoutStore()

function isWorkspaceOwnedForSharedLocalSplitLayout(
  environmentId: string,
  worktreeId: string
): boolean {
  if (isTabWindow()) {
    return false
  }
  if (
    hasWindowOwnershipSnapshotHydrated() &&
    !isWorkspaceOwnedByThisWindow(worktreeId, toRuntimeExecutionHostId(environmentId))
  ) {
    return false
  }
  return true
}

/**
 * Only the window that owns a workspace on a capable paired host reads/writes its shared saved
 * local split layout. Detached tab windows and other non-owning windows draw only a partial group
 * share and must never overwrite the workspace's saved local splits.
 */
export function canUseSharedPairedLocalSplitLayout(
  environmentId: string,
  worktreeId: string
): boolean {
  return (
    isPairedLocalSplitLayoutHostSupported(environmentId, worktreeId) &&
    isWorkspaceOwnedForSharedLocalSplitLayout(environmentId, worktreeId)
  )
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
  if (!canUseSharedPairedLocalSplitLayout(environmentId, worktreeId)) {
    return
  }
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
  if (isSeparatePairedSplitLayoutActiveForHost(state.settings, environmentId, worktreeId)) {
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

  const pendingSplits = peekPairedLocalPendingSplitGroups(environmentId, worktreeId)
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
  if (
    !isSeparatePairedSplitLayoutActiveForHost(state.settings, environmentId, worktreeId) ||
    !canUseSharedPairedLocalSplitLayout(environmentId, worktreeId)
  ) {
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

  // A partial frame omits tabs owned by another window; keep the full saved layout intact.
  const isPartialWindowShare = remoteLayout.filesInOtherWindows !== undefined
  if (!isPartialWindowShare) {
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
  }

  return {
    layout,
    view: mergeLocalSplitViewSelection(view, worktreeId, reconciled)
  }
}

/**
 * Apply a requested local target group or anchor after a server reply whose answering frame may
 * already have projected the minted tab into the local active group. Relocates the tab immediately
 * when already placed; otherwise records a pending target for the upcoming frame.
 */
export function applyPairedLocalTabTargetAfterReply(options: {
  environmentId: string
  worktreeId: string
  tabId: string
  targetGroupId?: string
  targetIndex?: number
  afterTabId?: string | null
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
    afterTabId,
    activate = true,
    moveLocalTabToGroup,
    redraw
  } = options
  if (!canUseSharedPairedLocalSplitLayout(environmentId, worktreeId)) {
    return false
  }
  const hostId = toRuntimeExecutionHostId(environmentId)
  const existing = pairedLocalSplitLayoutStore.get(hostId, worktreeId)
  const relocated = relocateTabInLocalSplitLayout(
    existing,
    tabId,
    targetGroupId,
    targetIndex,
    undefined,
    { activate, ...(afterTabId !== undefined ? { afterTabId } : {}) }
  )
  if (!relocated) {
    recordPairedLocalPendingTabPlacement(environmentId, worktreeId, tabId, {
      ...(targetGroupId ? { groupId: targetGroupId } : {}),
      ...(afterTabId !== undefined ? { afterTabId } : {}),
      ...(targetIndex !== undefined ? { index: targetIndex } : {})
    })
    return false
  }
  if (!sameLocalSplitStructure(existing, relocated)) {
    pairedLocalSplitLayoutStore.set(hostId, worktreeId, relocated)
  }
  const landedGroup = relocated.groups.find((group) => group.tabIds.includes(tabId))
  const resolvedGroupId = landedGroup?.id ?? targetGroupId
  if (!resolvedGroupId) {
    return false
  }
  const resolvedIndex =
    (afterTabId !== undefined || targetIndex !== undefined) && landedGroup
      ? landedGroup.tabIds.indexOf(tabId)
      : targetIndex
  const movedLocally =
    moveLocalTabToGroup?.(tabId, resolvedGroupId, resolvedIndex, activate) === true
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

type LocalSplitRouteStore = {
  getState: () => {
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
    createEmptySplitGroup: (
      worktreeId: string,
      sourceGroupId: string,
      direction: GroupSide,
      opts?: {
        activate?: boolean
        landing?: boolean
        groupId?: string
        layoutOwnerHandled?: boolean
      }
    ) => string | null
    closeEmptyGroup: (
      worktreeId: string,
      groupId: string,
      opts?: { layoutOwnerHandled?: boolean }
    ) => boolean
  }
}

/** Bind local-only split-group and tab-move callbacks for one server-drawn workspace route. */
export function bindPairedLocalRouteActions(
  store: LocalSplitRouteStore,
  worktreeId: string
): Pick<
  ServerLayoutApplyRoute,
  'moveLocalTabToGroup' | 'createLocalSplitGroup' | 'closeLocalEmptyGroup'
> {
  return {
    moveLocalTabToGroup: (tabId, groupId, index, activate) =>
      movePairedLocalFrameTabToGroup(store.getState(), worktreeId, tabId, groupId, index, activate),
    createLocalSplitGroup: (groupId, besideGroupId, direction) => {
      const state = store.getState()
      if (typeof state.createEmptySplitGroup !== 'function') {
        return false
      }
      return (
        state.createEmptySplitGroup(worktreeId, besideGroupId, direction, {
          activate: false,
          groupId,
          layoutOwnerHandled: true
        }) !== null
      )
    },
    closeLocalEmptyGroup: (groupId) => {
      const state = store.getState()
      if (typeof state.closeEmptyGroup !== 'function') {
        return false
      }
      const groups = state.groupsByWorktree[worktreeId] ?? []
      const target = groups.find((candidate) => candidate.id === groupId)
      if (!target || groups.length <= 1 || target.tabOrder.length > 0) {
        return false
      }
      return state.closeEmptyGroup(worktreeId, groupId, { layoutOwnerHandled: true })
    }
  }
}

/**
 * Handle a workspace `removed` frame: always clear this window's in-memory pending state, and
 * delete the shared persisted local split layout ONLY on genuine server deletion (not ownership
 * transfers to another window).
 */
export function handleRemovedPairedLocalSplitWorkspace(
  environmentId: string,
  worktreeId: string,
  reason?: WorkspaceLayoutRemovedReason
): void {
  clearPairedLocalPendingStateForWorkspace(environmentId, worktreeId)
  if (
    reason === 'window-transfer' ||
    !isWorkspaceOwnedForSharedLocalSplitLayout(environmentId, worktreeId)
  ) {
    return
  }
  pairedLocalSplitLayoutStore.removeWorkspace(toRuntimeExecutionHostId(environmentId), worktreeId)
}

export function forgetPairedLocalSplitLayoutHost(environmentId: string): void {
  clearPairedLocalPendingStateForHost(environmentId)
  pairedLocalSplitLayoutStore.removeHost(toRuntimeExecutionHostId(environmentId))
}

export function hydratedSeparateGroupsForMirror(
  environmentId: string,
  worktreeId: string
): { groups: TabGroup[]; layout: TabGroupLayoutNode | null; activeGroupId: string | null } | null {
  if (!canUseSharedPairedLocalSplitLayout(environmentId, worktreeId)) {
    return null
  }
  const saved = pairedLocalSplitLayoutStore.get(toRuntimeExecutionHostId(environmentId), worktreeId)
  if (!saved || saved.groups.length === 0) {
    return null
  }
  return hydratePairedLocalSplitGroups(saved, worktreeId)
}

export function resetPairedLocalSplitLayoutStateForTests(): void {
  resetPairedLocalPendingStateForTests()
  pairedLocalSplitLayoutStore.clear()
}
