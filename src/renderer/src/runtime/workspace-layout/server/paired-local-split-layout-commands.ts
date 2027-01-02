// Separate-layout command sanitization, local side-split creation, and server-refusal rollback.

import { toRuntimeExecutionHostId } from '#shared/execution-host/execution-host'
import { createNonSecureContextUuid as createBrowserUuid } from '#shared/identifiers/non-secure-context-uuid'
import {
  insertEmptySplitGroupInLocalSplitLayout,
  removeEmptySplitGroupFromLocalSplitLayout,
  snapshotLocalSplitLayoutFromGroups,
  snapshotLocalSplitLayoutFromPublished
} from '#shared/workspace-layout/tab-groups/paired-local-split-layout-codec'
import type { PairedLocalPendingTabPlacement } from '#shared/workspace-layout/tab-groups/paired-local-split-layout-placement'
import type {
  Tab,
  TabGroup,
  TabGroupLayoutNode
} from '#shared/workspace-layout/tab-groups/tab-types'
import type { NewGroupSplit } from '#shared/workspace-layout/workspace-layout-command-types'
import type { WindowLayoutCommand } from '../commands/layout-apply-send'
import { pairedLocalSplitLayoutStore } from './paired-local-split-layout-controller'
import { resolveSeparateEditorLifecycle } from './paired-local-split-layout-editor-lifecycle'
import {
  clearPairedLocalPendingSplitGroup,
  forgetPairedLocalPendingTabGroup,
  recordPairedLocalPendingSplitGroup,
  recordPairedLocalPendingTabPlacement
} from './paired-local-split-layout-pending'
import { serverLayoutApplyRoute, type ServerLayoutApplyRoute } from './server-layout-apply-routes'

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
  placement: PairedLocalPendingTabPlacement
}

export type SeparateCreatedLocalSplit = {
  worktreeId: string
  groupId: string
}

type SanitizedSeparateCommand = {
  command: WindowLayoutCommand
  pendingTabTargets?: readonly SeparatePendingTabTarget[]
  localSplitCreate?: {
    worktreeId: string
    groupId: string
    split: NewGroupSplit
    skipIfBesideEmpty?: boolean
  }
  localTargetGroupId?: string
  localTargetIndex?: number
}

type SeparateSplitDrawnSlice = {
  groupsByWorktree?: Record<string, TabGroup[]>
  layoutByWorktree?: Record<string, TabGroupLayoutNode>
  activeGroupIdByWorktree?: Record<string, string>
  unifiedTabsByWorktree?: Record<string, Tab[]>
}

export function isSeparatePairedSplitCommand(command: WindowLayoutCommand): boolean {
  return SEPARATE_SPLIT_ONLY_COMMANDS.has(command.type)
}

function buildPendingPlacement(fields: {
  groupId?: string
  afterTabId?: string | null
  index?: number
}): PairedLocalPendingTabPlacement | undefined {
  const { groupId, afterTabId, index } = fields
  if (!groupId && afterTabId === undefined && index === undefined) {
    return undefined
  }
  return {
    ...(groupId ? { groupId } : {}),
    ...(afterTabId !== undefined ? { afterTabId } : {}),
    ...(index !== undefined ? { index } : {})
  }
}

function sanitizeOpenEditorCommand(
  environmentId: string,
  worktreeId: string,
  command: Extract<WindowLayoutCommand, { type: 'openEditorTab' }>,
  route: ServerLayoutApplyRoute,
  drawn: SeparateSplitDrawnSlice
): SanitizedSeparateCommand {
  const { groupId, split, index, ...rest } = command
  const hostId = toRuntimeExecutionHostId(environmentId)
  const savedLocalLayout = pairedLocalSplitLayoutStore.get(hostId, worktreeId)
  const drawnGroups = drawn.groupsByWorktree?.[worktreeId] ?? []
  const isNewSplit = Boolean(
    groupId &&
    split &&
    !drawnGroups.some((group) => group.id === groupId) &&
    !savedLocalLayout?.groups.some((group) => group.id === groupId)
  )
  const lifecycle = resolveSeparateEditorLifecycle({
    environmentId,
    worktreeId,
    command,
    route,
    drawn,
    savedLocalLayout,
    isNewSplit
  })
  const targetIndex = index ?? lifecycle.replacedPreviewIndex
  const placement =
    lifecycle.reuseTabId === null
      ? buildPendingPlacement({ groupId, index: targetIndex })
      : undefined
  return {
    command: {
      ...rest,
      reuseTabId: lifecycle.reuseTabId,
      ...(lifecycle.replacePreviewTabId !== undefined
        ? { replacePreviewTabId: lifecycle.replacePreviewTabId }
        : {})
    },
    ...(placement ? { pendingTabTargets: [{ worktreeId, tabId: command.tabId, placement }] } : {}),
    ...(groupId && split ? { localSplitCreate: { worktreeId, groupId, split } } : {})
  }
}

function sanitizeMoveTabToWorkspaceCommand(
  command: Extract<WindowLayoutCommand, { type: 'moveTabToWorkspace' }>
): SanitizedSeparateCommand {
  const splitGroupId = command.splitSide && command.groupId ? createBrowserUuid() : undefined
  const placement = buildPendingPlacement({
    groupId: splitGroupId ?? command.groupId,
    afterTabId: splitGroupId ? undefined : command.afterTabId
  })
  const pendingTabTargets = placement
    ? command.tabs.map((entry) => ({
        worktreeId: command.toWorkspace,
        tabId: entry.newTabId,
        placement
      }))
    : undefined
  const localSplitCreate =
    splitGroupId && command.groupId && command.splitSide
      ? {
          worktreeId: command.toWorkspace,
          groupId: splitGroupId,
          split: { besideGroupId: command.groupId, direction: command.splitSide },
          skipIfBesideEmpty: true
        }
      : undefined
  const { groupId: _g, afterTabId: _a, splitSide: _s, ...rest } = command
  return {
    command: rest,
    ...(pendingTabTargets ? { pendingTabTargets } : {}),
    ...(localSplitCreate ? { localSplitCreate } : {})
  }
}

function sanitizeMovePaneToNewTabCommand(
  command: Extract<WindowLayoutCommand, { type: 'movePaneToNewTab' }>,
  route: ServerLayoutApplyRoute
): SanitizedSeparateCommand {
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

/**
 * Purely strip split/group placement from tab-opening commands sent to a paired server while
 * separate split layout is enabled, resolving local editor lifecycle and returning metadata to
 * commit once routing succeeds.
 */
export function sanitizeCommandForSeparatePairedSplitLayout(
  environmentId: string,
  worktreeId: string,
  command: WindowLayoutCommand,
  route: ServerLayoutApplyRoute,
  drawn: SeparateSplitDrawnSlice = {}
): SanitizedSeparateCommand {
  if (command.type === 'openEditorTab') {
    return sanitizeOpenEditorCommand(environmentId, worktreeId, command, route, drawn)
  }
  if (command.type === 'openBrowserTab') {
    const { groupId, split, afterTabId, index, ...rest } = command
    const placement = buildPendingPlacement({ groupId, afterTabId, index })
    return {
      command: rest,
      ...(placement
        ? { pendingTabTargets: [{ worktreeId, tabId: command.tabId, placement }] }
        : {}),
      ...(groupId && split ? { localSplitCreate: { worktreeId, groupId, split } } : {})
    }
  }
  if (command.type === 'openRoomTab') {
    const serverGroupId = route.serverLayout?.()?.groups[0]?.id ?? command.groupId
    const { groupId, split, afterTabId, index, ...rest } = command
    const placement = buildPendingPlacement({ groupId, afterTabId, index })
    return {
      command: { ...rest, groupId: serverGroupId },
      ...(placement
        ? { pendingTabTargets: [{ worktreeId, tabId: command.tabId, placement }] }
        : {}),
      ...(groupId && split ? { localSplitCreate: { worktreeId, groupId, split } } : {})
    }
  }
  if (command.type === 'moveTabToWorkspace') {
    return sanitizeMoveTabToWorkspaceCommand(command)
  }
  if (command.type === 'movePaneToNewTab') {
    return sanitizeMovePaneToNewTabCommand(command, route)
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
  createdLocalSplit?: SeparateCreatedLocalSplit
  localTargetGroupId?: string
  localTargetIndex?: number
} {
  const { environmentId, worktreeId, route, sanitized, drawn } = options
  let pendingTabTargets = sanitized.pendingTabTargets
  let createdLocalSplit: SeparateCreatedLocalSplit | undefined

  if (sanitized.localSplitCreate) {
    const {
      worktreeId: splitWorktreeId,
      groupId,
      split,
      skipIfBesideEmpty
    } = sanitized.localSplitCreate
    const hostId = toRuntimeExecutionHostId(environmentId)
    const splitRoute =
      splitWorktreeId === worktreeId
        ? route
        : serverLayoutApplyRoute(environmentId, splitWorktreeId)
    const drawnGroupsSnapshot = [...(drawn.groupsByWorktree?.[splitWorktreeId] ?? [])]
    const savedBefore = pairedLocalSplitLayoutStore.get(hostId, splitWorktreeId)
    const besideDrawn = drawnGroupsSnapshot.find((group) => group.id === split.besideGroupId)
    const besideSaved = savedBefore?.groups.find((group) => group.id === split.besideGroupId)
    const besideIsEmpty =
      skipIfBesideEmpty === true &&
      (besideDrawn
        ? besideDrawn.tabOrder.length === 0
        : besideSaved
          ? besideSaved.tabIds.length === 0
          : false)

    if (besideIsEmpty) {
      pendingTabTargets = pendingTabTargets?.map((target) =>
        target.worktreeId === splitWorktreeId && target.placement.groupId === groupId
          ? { ...target, placement: { ...target.placement, groupId: split.besideGroupId } }
          : target
      )
    } else {
      const alreadyExists =
        drawnGroupsSnapshot.some((group) => group.id === groupId) ||
        (savedBefore?.groups.some((group) => group.id === groupId) ?? false)
      if (!alreadyExists) {
        const createdInStore =
          splitRoute?.createLocalSplitGroup?.(groupId, split.besideGroupId, split.direction) ===
          true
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
              : snapshotLocalSplitLayoutFromPublished(splitRoute?.serverLayout?.()))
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
          createdLocalSplit = { worktreeId: splitWorktreeId, groupId }
        }
      }
    }
  }

  for (const target of pendingTabTargets ?? []) {
    recordPairedLocalPendingTabPlacement(
      environmentId,
      target.worktreeId,
      target.tabId,
      target.placement
    )
  }

  return {
    worktreeId,
    ...(pendingTabTargets ? { pendingTabTargets } : {}),
    ...(createdLocalSplit ? { createdLocalSplit } : {}),
    ...(sanitized.localTargetGroupId ? { localTargetGroupId: sanitized.localTargetGroupId } : {}),
    ...(sanitized.localTargetIndex !== undefined
      ? { localTargetIndex: sanitized.localTargetIndex }
      : {})
  }
}

/** Release the pending reservation for a newly created local split once the server succeeds. */
export function settleSeparateLocalSplitOnSuccess(
  environmentId: string,
  createdLocalSplit: SeparateCreatedLocalSplit | undefined
): void {
  if (!createdLocalSplit) {
    return
  }
  clearPairedLocalPendingSplitGroup(
    environmentId,
    createdLocalSplit.worktreeId,
    createdLocalSplit.groupId
  )
}

/** Clear pending local targets and collapse a newly created local split if still empty on refusal. */
export function rollbackSeparateLocalSplitForRefusal(options: {
  environmentId: string
  worktreeId?: string
  route: ServerLayoutApplyRoute
  pendingTabTargets?: readonly SeparatePendingTabTarget[]
  createdLocalSplit?: SeparateCreatedLocalSplit
}): void {
  const { environmentId, worktreeId, route, pendingTabTargets, createdLocalSplit } = options
  for (const target of pendingTabTargets ?? []) {
    forgetPairedLocalPendingTabGroup(
      environmentId,
      target.worktreeId,
      target.tabId,
      target.placement.groupId
    )
  }
  if (!createdLocalSplit) {
    return
  }
  const splitRoute =
    createdLocalSplit.worktreeId === worktreeId
      ? route
      : serverLayoutApplyRoute(environmentId, createdLocalSplit.worktreeId)
  clearPairedLocalPendingSplitGroup(
    environmentId,
    createdLocalSplit.worktreeId,
    createdLocalSplit.groupId
  )
  splitRoute?.closeLocalEmptyGroup?.(createdLocalSplit.groupId)
  const hostId = toRuntimeExecutionHostId(environmentId)
  const saved = pairedLocalSplitLayoutStore.get(hostId, createdLocalSplit.worktreeId)
  if (saved) {
    const removed = removeEmptySplitGroupFromLocalSplitLayout(saved, createdLocalSplit.groupId)
    if (removed.removed) {
      pairedLocalSplitLayoutStore.set(hostId, createdLocalSplit.worktreeId, removed.layout)
    }
  }
  if (createdLocalSplit.worktreeId !== worktreeId) {
    splitRoute?.redraw()
  }
}
