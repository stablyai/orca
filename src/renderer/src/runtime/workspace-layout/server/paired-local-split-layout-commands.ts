// Separate-layout command sanitization, local side-split creation, and server-refusal rollback.

import { toRuntimeExecutionHostId } from '#shared/execution-host/execution-host'
import {
  insertEmptySplitGroupInLocalSplitLayout,
  removeEmptySplitGroupFromLocalSplitLayout,
  snapshotLocalSplitLayoutFromGroups
} from '#shared/workspace-layout/tab-groups/paired-local-split-layout-codec'
import type { TabGroup, TabGroupLayoutNode } from '#shared/workspace-layout/tab-groups/tab-types'
import type {
  GroupSide,
  NewGroupSplit
} from '#shared/workspace-layout/workspace-layout-command-types'
import type { WindowLayoutCommand } from '../commands/layout-apply-send'
import {
  clearPairedLocalPendingSplitGroup,
  forgetPairedLocalPendingTabGroup,
  movePairedLocalFrameTabToGroup,
  pairedLocalSplitLayoutStore,
  recordPairedLocalPendingSplitGroup,
  recordPairedLocalPendingTabGroup
} from './paired-local-split-layout-controller'
import type { ServerLayoutApplyRoute } from './server-layout-apply-routes'

const SEPARATE_SPLIT_ONLY_COMMANDS: ReadonlySet<WindowLayoutCommand['type']> = new Set([
  'splitGroup',
  'createEmptyGroup',
  'closeEmptyGroup',
  'setGroupRatios',
  'moveTab',
  'moveTabs'
])

export type SeparatePendingTabTarget = {
  worktreeId: string
  tabId: string
  groupId: string
}

type SanitizedSeparateCommand = {
  command: WindowLayoutCommand
  pendingTabTargets?: readonly SeparatePendingTabTarget[]
  localSplitCreate?: { worktreeId: string; groupId: string; split: NewGroupSplit }
  localTargetGroupId?: string
  localTargetIndex?: number
}

type SeparateSplitDrawnSlice = {
  groupsByWorktree?: Record<string, TabGroup[]>
  layoutByWorktree?: Record<string, TabGroupLayoutNode>
  activeGroupIdByWorktree?: Record<string, string>
}

export function isSeparatePairedSplitCommand(command: WindowLayoutCommand): boolean {
  return SEPARATE_SPLIT_ONLY_COMMANDS.has(command.type)
}

/**
 * Purely strip split/group placement from tab-opening commands sent to a paired server while
 * separate split layout is enabled, returning metadata to commit once routing succeeds.
 */
export function sanitizeCommandForSeparatePairedSplitLayout(
  worktreeId: string,
  command: WindowLayoutCommand,
  route: ServerLayoutApplyRoute
): SanitizedSeparateCommand {
  if (command.type === 'openEditorTab') {
    const { groupId, split, index: _i, ...rest } = command
    return {
      command: rest,
      ...(groupId ? { pendingTabTargets: [{ worktreeId, tabId: command.tabId, groupId }] } : {}),
      ...(groupId && split ? { localSplitCreate: { worktreeId, groupId, split } } : {})
    }
  }
  if (command.type === 'openBrowserTab') {
    const { groupId, split, afterTabId: _a, index: _i, ...rest } = command
    return {
      command: rest,
      ...(groupId ? { pendingTabTargets: [{ worktreeId, tabId: command.tabId, groupId }] } : {}),
      ...(groupId && split ? { localSplitCreate: { worktreeId, groupId, split } } : {})
    }
  }
  if (command.type === 'openRoomTab') {
    const serverGroupId = route.serverLayout?.()?.groups[0]?.id ?? command.groupId
    const { groupId, split, afterTabId: _a, index: _i, ...rest } = command
    return {
      command: { ...rest, groupId: serverGroupId },
      ...(groupId ? { pendingTabTargets: [{ worktreeId, tabId: command.tabId, groupId }] } : {}),
      ...(groupId && split ? { localSplitCreate: { worktreeId, groupId, split } } : {})
    }
  }
  if (command.type === 'moveTabToWorkspace') {
    const pendingTabTargets = command.groupId
      ? command.tabs.map((entry) => ({
          worktreeId: command.toWorkspace,
          tabId: entry.newTabId,
          groupId: command.groupId!
        }))
      : undefined
    const { groupId: _g, afterTabId: _a, splitSide: _s, ...rest } = command
    return { command: rest, ...(pendingTabTargets ? { pendingTabTargets } : {}) }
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

/**
 * Commit pending local target metadata and create any missing local side-split group once a
 * sanitized command is confirmed to route to the paired server.
 */
export function commitSeparatePairedSplitCommand(options: {
  environmentId: string
  worktreeId: string
  route: ServerLayoutApplyRoute
  sanitized: SanitizedSeparateCommand
  drawn: SeparateSplitDrawnSlice
}): {
  worktreeId: string
  pendingTabTargets?: readonly SeparatePendingTabTarget[]
  createdLocalSplitGroupId?: string
  localTargetGroupId?: string
  localTargetIndex?: number
} {
  const { environmentId, worktreeId, route, sanitized, drawn } = options
  for (const target of sanitized.pendingTabTargets ?? []) {
    recordPairedLocalPendingTabGroup(environmentId, target.worktreeId, target.tabId, target.groupId)
  }

  let createdLocalSplitGroupId: string | undefined
  if (sanitized.localSplitCreate) {
    const { worktreeId: splitWorktreeId, groupId, split } = sanitized.localSplitCreate
    const hostId = toRuntimeExecutionHostId(environmentId)
    const drawnGroupsSnapshot = [...(drawn.groupsByWorktree?.[splitWorktreeId] ?? [])]
    const savedBefore = pairedLocalSplitLayoutStore.get(hostId, splitWorktreeId)
    const alreadyExists =
      drawnGroupsSnapshot.some((group) => group.id === groupId) ||
      (savedBefore?.groups.some((group) => group.id === groupId) ?? false)

    if (!alreadyExists) {
      const createdInStore =
        route.createLocalSplitGroup?.(groupId, split.besideGroupId, split.direction) === true
      const savedAfterStore = pairedLocalSplitLayoutStore.get(hostId, splitWorktreeId)
      let savedHasGroup = savedAfterStore?.groups.some((group) => group.id === groupId) ?? false
      if (!savedHasGroup) {
        const base =
          savedAfterStore ??
          (drawnGroupsSnapshot.length > 0
            ? snapshotLocalSplitLayoutFromGroups(
                drawnGroupsSnapshot,
                drawn.layoutByWorktree?.[splitWorktreeId],
                drawn.activeGroupIdByWorktree?.[splitWorktreeId]
              )
            : null)
        if (base) {
          const inserted = insertEmptySplitGroupInLocalSplitLayout(base, groupId, split)
          if (inserted.created) {
            pairedLocalSplitLayoutStore.set(hostId, splitWorktreeId, inserted.layout)
            savedHasGroup = true
          }
        }
      }
      if (createdInStore || savedHasGroup) {
        recordPairedLocalPendingSplitGroup(environmentId, splitWorktreeId, groupId)
        createdLocalSplitGroupId = groupId
      }
    }
  }

  return {
    worktreeId,
    ...(sanitized.pendingTabTargets ? { pendingTabTargets: sanitized.pendingTabTargets } : {}),
    ...(createdLocalSplitGroupId ? { createdLocalSplitGroupId } : {}),
    ...(sanitized.localTargetGroupId ? { localTargetGroupId: sanitized.localTargetGroupId } : {}),
    ...(sanitized.localTargetIndex !== undefined
      ? { localTargetIndex: sanitized.localTargetIndex }
      : {})
  }
}

/** Release the pending reservation for a newly created local split once the server succeeds. */
export function settleSeparateLocalSplitOnSuccess(
  environmentId: string,
  worktreeId: string,
  createdLocalSplitGroupId: string | undefined
): void {
  clearPairedLocalPendingSplitGroup(environmentId, worktreeId, createdLocalSplitGroupId)
}

/** Clear pending local targets and collapse a newly created local split if still empty on refusal. */
export function rollbackSeparateLocalSplitForRefusal(options: {
  environmentId: string
  worktreeId?: string
  route: ServerLayoutApplyRoute
  pendingTabTargets?: readonly SeparatePendingTabTarget[]
  createdLocalSplitGroupId?: string
}): void {
  const { environmentId, worktreeId, route, pendingTabTargets, createdLocalSplitGroupId } = options
  for (const target of pendingTabTargets ?? []) {
    forgetPairedLocalPendingTabGroup(environmentId, target.worktreeId, target.tabId, target.groupId)
  }
  if (!createdLocalSplitGroupId || !worktreeId) {
    return
  }
  clearPairedLocalPendingSplitGroup(environmentId, worktreeId, createdLocalSplitGroupId)
  route.closeLocalEmptyGroup?.(createdLocalSplitGroupId)
  const hostId = toRuntimeExecutionHostId(environmentId)
  const saved = pairedLocalSplitLayoutStore.get(hostId, worktreeId)
  if (!saved) {
    return
  }
  const removed = removeEmptySplitGroupFromLocalSplitLayout(saved, createdLocalSplitGroupId)
  if (removed.removed) {
    pairedLocalSplitLayoutStore.set(hostId, worktreeId, removed.layout)
  }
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
