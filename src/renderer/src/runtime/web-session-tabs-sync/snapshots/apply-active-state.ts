import type { applyWorktreeRecordUpdates } from './apply-worktree-records'
import { withWorktreeEntry, sameStringArray } from './state-equality-core'
import { withWorktreeTabEntry } from './presentation-record-drafts'
import { toVisibleTabType } from './state-equality-files'
import { toVisibleTabType as toContentVisibleTabType } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import {
  collectLayoutGroupIds,
  appendTabGroupLayout,
  pruneTabGroupLayout,
  tabGroupLayoutEqual
} from '../placement/tab-group-layout-tree'
import {
  pairedDesktopFrameKeepsActiveGroup,
  selectionAfterPairedDesktopFrame
} from './paired-desktop-frame-selection'

type ActiveStateContext = ReturnType<typeof applyWorktreeRecordUpdates>

export function applyActiveStateUpdates(context: ActiveStateContext) {
  const {
    state,
    snapshot,
    options,
    worktreeId,
    targetGroupId,
    nextGroups,
    clientOwnedPlacement,
    nextUnifiedTabs,
    nextTerminalTabs,
    nextWorktreeOpenFileIds,
    nextActiveUnifiedTabId,
    nextTabBarOrder,
    navigationIntentTab,
    honorSnapshotActiveFocus,
    intentMirroredAgent,
    activeMirroredAgentTabId,
    currentVisibleUnifiedTabId,
    currentVisibleStructuredTabId,
    currentActiveTerminalStillExists,
    currentActiveBrowserStillExists,
    currentActiveEditorStillExists,
    intentEditorFileId,
    nextActiveTerminalId,
    nextActiveBrowserWorkspaceId,
    nextActiveEditorFileId,
    intentTerminalId,
    intentBrowserWorkspaceId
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

  const nextLayoutByWorktree = (() => {
    if (!nextGroups) {
      return state.layoutByWorktree
    }
    if (clientOwnedPlacement) {
      const clientLayout =
        clientOwnedPlacement.layout ??
        (nextActiveGroupId ? { type: 'leaf' as const, groupId: nextActiveGroupId } : null)
      if (!clientLayout || tabGroupLayoutEqual(state.layoutByWorktree[worktreeId], clientLayout)) {
        return state.layoutByWorktree
      }
      return withWorktreeTabEntry(
        state,
        'layoutByWorktree',
        worktreeId,
        clientLayout,
        (current, next) => current === next,
        context.batchContext
      )
    }
    if (options?.preserveLocalLayout) {
      return state.layoutByWorktree
    }
    const validGroupIds = new Set(nextGroups.map((group) => group.id))
    const hostLayout = pruneTabGroupLayout(snapshot.tabGroupLayout, validGroupIds)
    const defaultLeafLayout = { type: 'leaf' as const, groupId: nextActiveGroupId ?? targetGroupId }
    const hostLayoutGroupIds = collectLayoutGroupIds(hostLayout ?? undefined)
    const hostGroupIds = new Set(snapshot.tabGroups?.map((group) => group.id) ?? [])
    const extraGroupIds = new Set(
      nextGroups
        .map((group) => group.id)
        .filter((groupId) =>
          hostLayout
            ? !hostLayoutGroupIds.has(groupId)
            : snapshot.tabGroups && snapshot.tabGroups.length > 0
              ? !hostGroupIds.has(groupId)
              : false
        )
    )
    const localExtraLayout = pruneTabGroupLayout(state.layoutByWorktree[worktreeId], extraGroupIds)
    const hostBaseLayout =
      hostLayout ?? (snapshot.tabGroups && snapshot.tabGroups.length > 0 ? defaultLeafLayout : null)
    const fallbackLayout =
      appendTabGroupLayout(hostBaseLayout, localExtraLayout) ??
      (snapshot.tabGroups && snapshot.tabGroups.length > 0
        ? defaultLeafLayout
        : state.layoutByWorktree[worktreeId]
          ? null
          : defaultLeafLayout)
    if (
      !fallbackLayout ||
      tabGroupLayoutEqual(state.layoutByWorktree[worktreeId], fallbackLayout)
    ) {
      return state.layoutByWorktree
    }
    return withWorktreeTabEntry(
      state,
      'layoutByWorktree',
      worktreeId,
      fallbackLayout,
      (current, next) => current === next,
      context.batchContext
    )
  })()

  const nextTabBarOrderByWorktree = withWorktreeEntry(
    state,
    'tabBarOrderByWorktree',
    worktreeId,
    nextTabBarOrder.length > 0 ? nextTabBarOrder : null,
    (a, b) => sameStringArray(a ?? [], b ?? []),
    context.batchContext
  )
  const kept = keepsSelection ? selectionAfterPairedDesktopFrame(context, nextActiveGroupId) : null
  const nextActiveWorktreeTabId = kept
    ? kept.workspace.terminal
    : (intentTerminalId ??
      intentMirroredAgent?.unifiedTab.id ??
      currentVisibleStructuredTabId ??
      nextActiveTerminalId)
  const nextWorktreeBrowserId = kept ? kept.workspace.browser : nextActiveBrowserWorkspaceId
  const nextWorktreeFileId = kept ? kept.workspace.file : nextActiveEditorFileId
  const nextActiveTabIdByWorktree = withWorktreeEntry(
    state,
    'activeTabIdByWorktree',
    worktreeId,
    nextActiveWorktreeTabId,
    (current, next) => (current ?? null) === next,
    context.batchContext,
    false
  )
  const nextActiveBrowserTabIdByWorktree = withWorktreeEntry(
    state,
    'activeBrowserTabIdByWorktree',
    worktreeId,
    nextWorktreeBrowserId,
    (current, next) => (current ?? null) === next,
    context.batchContext,
    false
  )
  const nextActiveFileIdByWorktree = withWorktreeEntry(
    state,
    'activeFileIdByWorktree',
    worktreeId,
    nextWorktreeFileId,
    (current, next) => (current ?? null) === next,
    context.batchContext,
    false
  )

  const isActiveWorktree = state.activeWorktreeId === worktreeId
  const focusIntentVisibleTabType =
    navigationIntentTab?.type === 'agent-session' && intentMirroredAgent
      ? ('agent-session' as const)
      : navigationIntentTab?.type === 'browser' && intentBrowserWorkspaceId
        ? ('browser' as const)
        : navigationIntentTab?.type === 'terminal' && intentTerminalId
          ? ('terminal' as const)
          : intentEditorFileId
            ? ('editor' as const)
            : null
  const snapshotVisibleTabType =
    snapshot.activeTabType === 'agent-session' && activeMirroredAgentTabId
      ? ('agent-session' as const)
      : snapshot.activeTabType === 'browser' && nextActiveBrowserWorkspaceId
        ? ('browser' as const)
        : snapshot.activeTabType === 'terminal' && nextActiveTerminalId
          ? ('terminal' as const)
          : (snapshot.activeTabType === 'markdown' || snapshot.activeTabType === 'file') &&
              nextActiveEditorFileId
            ? ('editor' as const)
            : null
  const currentVisibleTabType =
    state.activeTabTypeByWorktree[worktreeId] ?? (isActiveWorktree ? state.activeTabType : null)
  const currentVisibleTabTypeStillValid =
    currentVisibleStructuredTabId !== null
      ? ('agent-session' as const)
      : currentVisibleTabType === 'agent-session' &&
          currentVisibleUnifiedTabId &&
          nextUnifiedTabs?.some(
            (tab) =>
              tab.id === currentVisibleUnifiedTabId &&
              toContentVisibleTabType(tab.contentType) === 'agent-session'
          )
        ? ('agent-session' as const)
        : currentVisibleTabType === 'browser' && currentActiveBrowserStillExists
          ? ('browser' as const)
          : currentVisibleTabType === 'editor' && currentActiveEditorStillExists
            ? ('editor' as const)
            : currentVisibleTabType === 'terminal' && currentActiveTerminalStillExists
              ? ('terminal' as const)
              : null
  const activeUnifiedTab =
    nextActiveUnifiedTabId && nextUnifiedTabs
      ? (nextUnifiedTabs.find((tab) => tab.id === nextActiveUnifiedTabId) ?? null)
      : null
  const fallbackVisibleTabType =
    activeUnifiedTab !== null
      ? toVisibleTabType(activeUnifiedTab)
      : nextActiveTerminalId
        ? ('terminal' as const)
        : nextActiveBrowserWorkspaceId
          ? ('browser' as const)
          : nextActiveEditorFileId
            ? ('editor' as const)
            : ('terminal' as const)
  const nextVisibleTabType = kept
    ? kept.workspace.type
    : honorSnapshotActiveFocus
      ? (focusIntentVisibleTabType ??
        currentVisibleTabTypeStillValid ??
        snapshotVisibleTabType ??
        fallbackVisibleTabType)
      : (currentVisibleTabTypeStillValid ?? snapshotVisibleTabType ?? fallbackVisibleTabType)

  const currentActiveTerminalStillValid =
    state.activeTabId && (nextTerminalTabs ?? []).some((tab) => tab.id === state.activeTabId)
      ? state.activeTabId
      : null
  const currentActiveEditorStillValid =
    state.activeFileId && nextWorktreeOpenFileIds.has(state.activeFileId)
      ? state.activeFileId
      : null
  const nextActiveTabId = kept
    ? kept.shown.terminal
    : isActiveWorktree
      ? (intentTerminalId ??
        intentMirroredAgent?.unifiedTab.id ??
        (snapshot.activeTabType === 'terminal'
          ? nextActiveTerminalId
          : (currentActiveTerminalStillValid ?? nextActiveTerminalId)))
      : state.activeTabId
  const nextActiveBrowserTabId = kept
    ? kept.shown.browser
    : isActiveWorktree
      ? nextActiveBrowserWorkspaceId
      : state.activeBrowserTabId
  const nextActiveFileId = kept
    ? kept.shown.file
    : isActiveWorktree
      ? snapshot.activeTabType === 'markdown' || snapshot.activeTabType === 'file'
        ? nextActiveEditorFileId
        : (currentActiveEditorStillValid ?? nextActiveEditorFileId)
      : state.activeFileId
  const nextActiveTabType = kept
    ? kept.shown.type
    : isActiveWorktree && nextVisibleTabType
      ? nextVisibleTabType
      : state.activeTabType
  const nextActiveTabTypeByWorktree =
    nextVisibleTabType && state.activeTabTypeByWorktree[worktreeId] !== nextVisibleTabType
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
    nextActiveGroupIdByWorktree,
    nextLayoutByWorktree,
    nextTabBarOrderByWorktree,
    nextActiveTabIdByWorktree,
    nextActiveBrowserTabIdByWorktree,
    nextActiveFileIdByWorktree,
    nextActiveTabId,
    nextActiveBrowserTabId,
    nextActiveFileId,
    nextActiveTabType,
    nextActiveTabTypeByWorktree
  }
}
