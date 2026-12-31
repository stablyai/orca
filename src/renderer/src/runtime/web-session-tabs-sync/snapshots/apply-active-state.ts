import type { applyWorktreeRecordUpdates } from './apply-worktree-records'
import { withWorktreeEntry, sameStringArray } from './state-equality-core'
import { withWorktreeTabEntry } from './presentation-record-drafts'
import { pruneTabGroupLayout } from '#shared/workspace-layout/tab-groups/tab-group-moves'
import type { TabGroupLayoutNode } from '#shared/workspace-layout/tab-groups/tab-types'
import {
  collectLayoutGroupIds,
  appendTabGroupLayout,
  tabGroupLayoutEqual
} from '../placement/tab-group-layout-tree'
import { selectionAfterFrame } from './frame-selection'
import {
  pairedDesktopFrameKeepsActiveGroup,
  selectionAfterPairedDesktopFrame,
  selectsPairedDesktopPage
} from './paired-desktop-frame-selection'

type ActiveStateContext = ReturnType<typeof applyWorktreeRecordUpdates>

/** The host's split layout plus this client's own groups; null keeps the current layout. */
function mergeHostLayout(
  { state, snapshot, worktreeId, targetGroupId }: ActiveStateContext,
  groupIds: readonly string[],
  activeGroupId: string | null
): TabGroupLayoutNode | null {
  const currentLayout = state.layoutByWorktree[worktreeId]
  const hostLayout = pruneTabGroupLayout(snapshot.tabGroupLayout, new Set(groupIds))
  const defaultLeafLayout = { type: 'leaf' as const, groupId: activeGroupId ?? targetGroupId }
  const hostHasGroups = Boolean(snapshot.tabGroups && snapshot.tabGroups.length > 0)
  const hostPlacedGroupIds = hostLayout
    ? collectLayoutGroupIds(hostLayout)
    : new Set(snapshot.tabGroups?.map((group) => group.id) ?? [])
  const extraGroupIds = new Set(
    hostLayout || hostHasGroups
      ? groupIds.filter((groupId) => !hostPlacedGroupIds.has(groupId))
      : []
  )
  const localExtraLayout = pruneTabGroupLayout(currentLayout, extraGroupIds)
  const hostBaseLayout = hostLayout ?? (hostHasGroups ? defaultLeafLayout : null)
  return (
    appendTabGroupLayout(hostBaseLayout, localExtraLayout) ??
    (hostHasGroups || !currentLayout ? defaultLeafLayout : null)
  )
}

function resolveNextLayouts(
  context: ActiveStateContext,
  activeGroupId: string | null
): ActiveStateContext['state']['layoutByWorktree'] {
  const { state, options, worktreeId, nextGroups, clientOwnedPlacement } = context
  if (!nextGroups || (!clientOwnedPlacement && options?.preserveLocalLayout)) {
    return state.layoutByWorktree
  }
  const layout = clientOwnedPlacement
    ? (clientOwnedPlacement.layout ??
      (activeGroupId ? { type: 'leaf' as const, groupId: activeGroupId } : null))
    : mergeHostLayout(
        context,
        nextGroups.map((group) => group.id),
        activeGroupId
      )
  if (!layout || tabGroupLayoutEqual(state.layoutByWorktree[worktreeId], layout)) {
    return state.layoutByWorktree
  }
  return withWorktreeTabEntry(
    state,
    'layoutByWorktree',
    worktreeId,
    layout,
    (current, next) => current === next,
    context.batchContext
  )
}

/** Null means none here, which differs from a workspace that never recorded one. */
function withActiveIdEntry(
  { state, worktreeId, batchContext }: ActiveStateContext,
  recordKey: 'activeTabIdByWorktree' | 'activeBrowserTabIdByWorktree' | 'activeFileIdByWorktree',
  nextId: string | null
): Record<string, string | null> {
  return withWorktreeEntry(
    state,
    recordKey,
    worktreeId,
    nextId,
    (current, next) => (current ?? null) === next,
    batchContext,
    false
  )
}

export function applyActiveStateUpdates(context: ActiveStateContext) {
  const {
    state,
    snapshot,
    options,
    worktreeId,
    targetGroupId,
    nextGroups,
    clientOwnedPlacement,
    nextActiveUnifiedTabId,
    nextTabBarOrder,
    honorSnapshotActiveFocus
  } = context

  const nextActiveGroupId = clientOwnedPlacement
    ? clientOwnedPlacement.activeGroupId
    : (nextGroups?.find((group) => group.activeTabId === nextActiveUnifiedTabId)?.id ??
      nextGroups?.find((group) => group.id === snapshot.activeGroupId)?.id ??
      nextGroups?.[0]?.id ??
      null)
  // A paired desktop's own frame moves the user's focus only when its page held it or they asked.
  const keepsSelection = options?.contentScope === 'browser' && !honorSnapshotActiveFocus
  const nextActiveGroupIdByWorktree =
    nextGroups &&
    !(keepsSelection && pairedDesktopFrameKeepsActiveGroup(context)) &&
    state.activeGroupIdByWorktree[worktreeId] !== nextActiveGroupId
      ? withWorktreeTabEntry(
          state,
          'activeGroupIdByWorktree',
          worktreeId,
          nextActiveGroupId ?? targetGroupId,
          (current, next) => current === next,
          context.batchContext
        )
      : state.activeGroupIdByWorktree

  const nextLayoutByWorktree = resolveNextLayouts(context, nextActiveGroupId)

  const nextTabBarOrderByWorktree = withWorktreeEntry(
    state,
    'tabBarOrderByWorktree',
    worktreeId,
    nextTabBarOrder.length > 0 ? nextTabBarOrder : null,
    (a, b) => sameStringArray(a ?? [], b ?? []),
    context.batchContext
  )
  const { workspace, shown } =
    keepsSelection || selectsPairedDesktopPage(context, nextActiveGroupId)
      ? selectionAfterPairedDesktopFrame(context, nextActiveGroupId)
      : selectionAfterFrame(context, nextActiveGroupId)
  const nextActiveTabIdByWorktree = withActiveIdEntry(
    context,
    'activeTabIdByWorktree',
    workspace.terminal
  )
  const nextActiveBrowserTabIdByWorktree = withActiveIdEntry(
    context,
    'activeBrowserTabIdByWorktree',
    workspace.browser
  )
  const nextActiveFileIdByWorktree = withActiveIdEntry(
    context,
    'activeFileIdByWorktree',
    workspace.file
  )

  const nextActiveTabTypeByWorktree =
    workspace.type && state.activeTabTypeByWorktree[worktreeId] !== workspace.type
      ? withWorktreeEntry(
          state,
          'activeTabTypeByWorktree',
          worktreeId,
          workspace.type,
          (current, next) => current === next,
          context.batchContext
        )
      : state.activeTabTypeByWorktree

  return {
    ...context,
    nextActiveGroupIdByWorktree,
    nextLayoutByWorktree,
    nextTabBarOrderByWorktree,
    nextActiveTabIdByWorktree,
    nextActiveBrowserTabIdByWorktree,
    nextActiveFileIdByWorktree,
    nextActiveTabId: shown.terminal,
    nextActiveBrowserTabId: shown.browser,
    nextActiveFileId: shown.file,
    nextActiveTabType: shown.type,
    nextActiveTabTypeByWorktree
  }
}
