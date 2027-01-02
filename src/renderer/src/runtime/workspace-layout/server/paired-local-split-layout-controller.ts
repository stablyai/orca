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
import type { WindowLayoutCommand } from '../commands/layout-apply-send'
import type { ServerLayoutApplyRoute } from './server-layout-apply-routes'

export const pairedLocalSplitLayoutStore = createPairedLocalSplitLayoutStore()

const SEPARATE_SPLIT_ONLY_COMMANDS: ReadonlySet<WindowLayoutCommand['type']> = new Set([
  'splitGroup',
  'createEmptyGroup',
  'closeEmptyGroup',
  'setGroupRatios',
  'moveTab',
  'moveTabs'
])

const MAX_PENDING_TAB_GROUPS = 200
const pendingTabGroupsByWorkspace = new Map<string, Map<string, string>>()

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

export function isSeparatePairedSplitCommand(command: WindowLayoutCommand): boolean {
  return SEPARATE_SPLIT_ONLY_COMMANDS.has(command.type)
}

/**
 * Strip split/group placement from tab-opening commands sent to a paired server while separate
 * split layout is enabled, so opening or moving a tab never mutates or fails on the server's split tree.
 */
export function sanitizeCommandForSeparatePairedSplitLayout(
  environmentId: string,
  worktreeId: string,
  command: WindowLayoutCommand,
  route: ServerLayoutApplyRoute
): { command: WindowLayoutCommand; localTargetGroupId?: string; localTargetIndex?: number } {
  if (command.type === 'openEditorTab') {
    recordPairedLocalPendingTabGroup(environmentId, worktreeId, command.tabId, command.groupId)
    const { groupId: _g, split: _s, index: _i, ...rest } = command
    return { command: rest }
  }
  if (command.type === 'openBrowserTab') {
    recordPairedLocalPendingTabGroup(environmentId, worktreeId, command.tabId, command.groupId)
    const { groupId: _g, split: _s, afterTabId: _a, index: _i, ...rest } = command
    return { command: rest }
  }
  if (command.type === 'openRoomTab') {
    recordPairedLocalPendingTabGroup(environmentId, worktreeId, command.tabId, command.groupId)
    const serverGroupId = route.serverLayout?.()?.groups[0]?.id ?? command.groupId
    const { split: _s, afterTabId: _a, index: _i, ...rest } = command
    return { command: { ...rest, groupId: serverGroupId } }
  }
  if (command.type === 'moveTabToWorkspace') {
    if (command.groupId) {
      for (const entry of command.tabs) {
        recordPairedLocalPendingTabGroup(
          environmentId,
          command.toWorkspace,
          entry.newTabId,
          command.groupId
        )
      }
    }
    const { groupId: _g, afterTabId: _a, splitSide: _s, ...rest } = command
    return { command: rest }
  }
  if (command.type === 'movePaneToNewTab') {
    const serverTabId = route.serverTabId(command.tabId)
    const serverLayout = route.serverLayout?.()
    const serverGroupId =
      (serverTabId
        ? serverLayout?.groups.find((group) => group.tabIds.includes(serverTabId))?.id
        : undefined) ??
      serverLayout?.groups[0]?.id ??
      command.groupId
    const { index: localTargetIndex, ...rest } = command
    return {
      command: { ...rest, groupId: serverGroupId },
      localTargetGroupId: command.groupId,
      ...(localTargetIndex !== undefined ? { localTargetIndex } : {})
    }
  }
  return { command }
}

type LocalSplitStoreSlice = {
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

/** Snapshot all currently displayed workspaces for `environmentId` on `false -> true` toggle. */
export function seedPairedLocalSplitLayoutsOnEnable(
  environmentId: string,
  worktreeIds: Iterable<string>,
  state: Pick<
    LocalSplitStoreSlice,
    'groupsByWorktree' | 'layoutByWorktree' | 'activeGroupIdByWorktree'
  >
): void {
  for (const worktreeId of worktreeIds) {
    capturePairedLocalSplitLayoutFromState(environmentId, worktreeId, state)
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
  moveLocalTabToGroup?: (tabId: string, groupId: string, index?: number) => boolean
  redraw?: () => void
}): boolean {
  const {
    environmentId,
    worktreeId,
    tabId,
    targetGroupId,
    targetIndex,
    moveLocalTabToGroup,
    redraw
  } = options
  const hostId = toRuntimeExecutionHostId(environmentId)
  const existing = pairedLocalSplitLayoutStore.get(hostId, worktreeId)
  const relocated = relocateTabInLocalSplitLayout(existing, tabId, targetGroupId, targetIndex)
  if (!relocated) {
    recordPairedLocalPendingTabGroup(environmentId, worktreeId, tabId, targetGroupId)
    return false
  }
  if (!sameLocalSplitStructure(existing, relocated)) {
    pairedLocalSplitLayoutStore.set(hostId, worktreeId, relocated)
  }
  const movedLocally = moveLocalTabToGroup?.(tabId, targetGroupId, targetIndex) === true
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
      opts?: { recordInteraction?: boolean; layoutOwnerHandled?: boolean }
    ) => void
  },
  worktreeId: string,
  tabId: string,
  groupId: string,
  index?: number
): boolean {
  if (
    state.moveUnifiedTabToGroup(tabId, groupId, {
      ...(index !== undefined ? { index } : {}),
      activate: true,
      recordInteraction: false
    })
  ) {
    return true
  }
  if (index === undefined) {
    return false
  }
  const group = state.groupsByWorktree[worktreeId]?.find((candidate) => candidate.id === groupId)
  if (!group || !group.tabOrder.includes(tabId)) {
    return false
  }
  const withoutTab = group.tabOrder.filter((id) => id !== tabId)
  const insertAt = Math.min(Math.max(index, 0), withoutTab.length)
  const nextOrder = [...withoutTab]
  nextOrder.splice(insertAt, 0, tabId)
  state.reorderUnifiedTabs(groupId, nextOrder, {
    recordInteraction: false,
    layoutOwnerHandled: true
  })
  return true
}

/** Observe live setting toggles and local split edits for one paired server's layout stream. */
export function createPairedSeparateLayoutObserver(options: {
  environmentId: string
  initialSeparate: boolean
  isLive: () => boolean
  getGated: () => ReadonlySet<string>
  isApplyingFrame: () => boolean
  onEnabled: () => void
  onDisabled: () => void
}): {
  isSeparate: () => boolean
  onStoreChange: (state: LocalSplitStoreSlice, previous: LocalSplitStoreSlice) => void
} {
  let separate = options.initialSeparate
  return {
    isSeparate: () => separate,
    onStoreChange: (state, previous) => {
      const nextSeparate = isSeparatePairedSplitLayoutWorkspace(
        state.settings,
        options.environmentId
      )
      if (nextSeparate !== separate) {
        separate = nextSeparate
        if (nextSeparate) {
          seedPairedLocalSplitLayoutsOnEnable(options.environmentId, options.getGated(), state)
          options.onEnabled()
        } else {
          options.onDisabled()
        }
        return
      }
      if (!nextSeparate || !options.isLive() || options.isApplyingFrame()) {
        return
      }
      if (
        state.groupsByWorktree === previous.groupsByWorktree &&
        state.layoutByWorktree === previous.layoutByWorktree &&
        state.activeGroupIdByWorktree === previous.activeGroupIdByWorktree
      ) {
        return
      }
      for (const worktreeId of options.getGated()) {
        if (
          state.groupsByWorktree[worktreeId] !== previous.groupsByWorktree[worktreeId] ||
          state.layoutByWorktree?.[worktreeId] !== previous.layoutByWorktree?.[worktreeId] ||
          state.activeGroupIdByWorktree[worktreeId] !== previous.activeGroupIdByWorktree[worktreeId]
        ) {
          capturePairedLocalSplitLayoutFromState(options.environmentId, worktreeId, state)
        }
      }
    }
  }
}

export function forgetPairedLocalSplitLayoutWorkspace(
  environmentId: string,
  worktreeId: string
): void {
  pendingTabGroupsByWorkspace.delete(pendingKey(environmentId, worktreeId))
  pairedLocalSplitLayoutStore.removeWorkspace(toRuntimeExecutionHostId(environmentId), worktreeId)
}

export function forgetPairedLocalSplitLayoutHost(environmentId: string): void {
  const prefix = `${environmentId}\0`
  for (const key of pendingTabGroupsByWorkspace.keys()) {
    if (key.startsWith(prefix)) {
      pendingTabGroupsByWorkspace.delete(key)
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
  pairedLocalSplitLayoutStore.clear()
}
