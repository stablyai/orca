import type { applyWorktreeRecordUpdates } from './apply-worktree-records'
import { withWorktreeEntry, sameStringArray } from './state-equality-core'
import { withWorktreeTabEntry } from './presentation-record-drafts'
import { toVisibleTabType } from './state-equality-files'
import type { TabGroupLayoutNode } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import { toVisibleTabType as toContentVisibleTabType } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import {
  collectLayoutGroupIds,
  appendTabGroupLayout,
  pruneTabGroupLayout,
  tabGroupLayoutEqual
} from '../placement/tab-group-layout-tree'

type ActiveStateContext = ReturnType<typeof applyWorktreeRecordUpdates>

type VisibleTabType = 'agent-session' | 'browser' | 'terminal' | 'editor'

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

/** What the tab this client asked to open shows, once its mirror exists. */
function visibleTypeOfIntent({
  navigationIntentTab,
  intentMirroredAgent,
  intentBrowserWorkspaceId,
  intentTerminalId,
  intentEditorFileId
}: ActiveStateContext): VisibleTabType | null {
  const intentType = navigationIntentTab?.type
  if (intentType === 'agent-session' && intentMirroredAgent) {
    return 'agent-session'
  }
  if (intentType === 'browser' && intentBrowserWorkspaceId) {
    return 'browser'
  }
  if (intentType === 'terminal' && intentTerminalId) {
    return 'terminal'
  }
  return intentEditorFileId ? 'editor' : null
}

/** What the user already looks at here, while it still exists. */
function visibleTypeStillShown(context: ActiveStateContext): VisibleTabType | null {
  const { state, worktreeId, nextUnifiedTabs, currentVisibleUnifiedTabId } = context
  if (context.currentVisibleStructuredTabId !== null) {
    return 'agent-session'
  }
  const current =
    state.activeTabTypeByWorktree[worktreeId] ??
    (state.activeWorktreeId === worktreeId ? state.activeTabType : null)
  switch (current) {
    case 'agent-session':
      return currentVisibleUnifiedTabId &&
        nextUnifiedTabs?.some(
          (tab) =>
            tab.id === currentVisibleUnifiedTabId &&
            toContentVisibleTabType(tab.contentType) === 'agent-session'
        )
        ? 'agent-session'
        : null
    case 'browser':
      return context.currentActiveBrowserStillExists ? 'browser' : null
    case 'editor':
      return context.currentActiveEditorStillExists ? 'editor' : null
    case 'terminal':
      return context.currentActiveTerminalStillExists ? 'terminal' : null
    case 'simulator':
    case null:
      break
  }
  return null
}

function visibleTypeOnHost({
  snapshot,
  activeMirroredAgentTabId,
  nextActiveBrowserWorkspaceId,
  nextActiveTerminalId,
  nextActiveEditorFileId
}: ActiveStateContext): VisibleTabType | null {
  switch (snapshot.activeTabType) {
    case 'agent-session':
      return activeMirroredAgentTabId ? 'agent-session' : null
    case 'browser':
      return nextActiveBrowserWorkspaceId ? 'browser' : null
    case 'terminal':
      return nextActiveTerminalId ? 'terminal' : null
    case 'markdown':
    case 'file':
      return nextActiveEditorFileId ? 'editor' : null
    case null:
      break
  }
  return null
}

function fallbackVisibleType({
  nextUnifiedTabs,
  nextActiveUnifiedTabId,
  nextActiveTerminalId,
  nextActiveBrowserWorkspaceId,
  nextActiveEditorFileId
}: ActiveStateContext) {
  const activeUnifiedTab = nextActiveUnifiedTabId
    ? nextUnifiedTabs?.find((tab) => tab.id === nextActiveUnifiedTabId)
    : undefined
  if (activeUnifiedTab) {
    return toVisibleTabType(activeUnifiedTab)
  }
  if (nextActiveTerminalId) {
    return 'terminal' as const
  }
  if (nextActiveBrowserWorkspaceId) {
    return 'browser' as const
  }
  return nextActiveEditorFileId ? ('editor' as const) : ('terminal' as const)
}

export function applyActiveStateUpdates(context: ActiveStateContext) {
  const {
    state,
    snapshot,
    worktreeId,
    targetGroupId,
    nextGroups,
    clientOwnedPlacement,
    nextTerminalTabs,
    nextWorktreeOpenFileIds,
    nextActiveUnifiedTabId,
    nextTabBarOrder,
    honorSnapshotActiveFocus,
    intentMirroredAgent,
    currentVisibleStructuredTabId,
    nextActiveTerminalId,
    nextActiveBrowserWorkspaceId,
    nextActiveEditorFileId,
    intentTerminalId
  } = context

  const nextActiveGroupId = clientOwnedPlacement
    ? clientOwnedPlacement.activeGroupId
    : (nextGroups?.find((group) => group.activeTabId === nextActiveUnifiedTabId)?.id ??
      nextGroups?.find((group) => group.id === snapshot.activeGroupId)?.id ??
      nextGroups?.[0]?.id ??
      null)
  const nextActiveGroupIdByWorktree =
    nextGroups && state.activeGroupIdByWorktree[worktreeId] !== nextActiveGroupId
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
  const nextActiveWorktreeTabId =
    intentTerminalId ??
    intentMirroredAgent?.unifiedTab.id ??
    currentVisibleStructuredTabId ??
    nextActiveTerminalId
  const nextActiveTabIdByWorktree = withActiveIdEntry(
    context,
    'activeTabIdByWorktree',
    nextActiveWorktreeTabId
  )
  const nextActiveBrowserTabIdByWorktree = withActiveIdEntry(
    context,
    'activeBrowserTabIdByWorktree',
    nextActiveBrowserWorkspaceId
  )
  const nextActiveFileIdByWorktree = withActiveIdEntry(
    context,
    'activeFileIdByWorktree',
    nextActiveEditorFileId
  )

  const isActiveWorktree = state.activeWorktreeId === worktreeId
  const nextVisibleTabType =
    (honorSnapshotActiveFocus ? visibleTypeOfIntent(context) : null) ??
    visibleTypeStillShown(context) ??
    visibleTypeOnHost(context) ??
    fallbackVisibleType(context)

  const currentActiveTerminalStillValid =
    state.activeTabId && (nextTerminalTabs ?? []).some((tab) => tab.id === state.activeTabId)
      ? state.activeTabId
      : null
  const currentActiveEditorStillValid =
    state.activeFileId && nextWorktreeOpenFileIds.has(state.activeFileId)
      ? state.activeFileId
      : null
  const nextActiveTabId = isActiveWorktree
    ? (intentTerminalId ??
      intentMirroredAgent?.unifiedTab.id ??
      (snapshot.activeTabType === 'terminal'
        ? nextActiveTerminalId
        : (currentActiveTerminalStillValid ?? nextActiveTerminalId)))
    : state.activeTabId
  const nextActiveBrowserTabId = isActiveWorktree
    ? nextActiveBrowserWorkspaceId
    : state.activeBrowserTabId
  const nextActiveFileId = isActiveWorktree
    ? snapshot.activeTabType === 'markdown' || snapshot.activeTabType === 'file'
      ? nextActiveEditorFileId
      : (currentActiveEditorStillValid ?? nextActiveEditorFileId)
    : state.activeFileId
  const nextActiveTabType = isActiveWorktree ? nextVisibleTabType : state.activeTabType
  const nextActiveTabTypeByWorktree =
    state.activeTabTypeByWorktree[worktreeId] !== nextVisibleTabType
      ? withWorktreeEntry(
          state,
          'activeTabTypeByWorktree',
          worktreeId,
          nextVisibleTabType,
          (current, next) => current === next,
          context.batchContext
        )
      : state.activeTabTypeByWorktree

  return {
    ...context,
    nextActiveGroupId,
    nextActiveGroupIdByWorktree,
    nextLayoutByWorktree,
    nextTabBarOrderByWorktree,
    nextActiveTabIdByWorktree,
    nextActiveBrowserTabIdByWorktree,
    nextActiveFileIdByWorktree,
    nextVisibleTabType,
    nextActiveTabId,
    nextActiveBrowserTabId,
    nextActiveFileId,
    nextActiveTabType,
    nextActiveTabTypeByWorktree
  }
}
