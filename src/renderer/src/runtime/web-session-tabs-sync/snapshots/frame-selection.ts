import { createDraftOverlay } from '../../../store/status-transaction/draft-overlay'
import { deriveActiveSurfaceForWorktree } from '../../../store/slices/tabs/tabs-surface'
import type { applyWorktreeRecordUpdates } from './apply-worktree-records'
import { toVisibleTabType } from './state-equality-files'
import { toVisibleTabType as toContentVisibleTabType } from '../../../../../shared/workspace-layout/tab-groups/tab-types'

type ActiveStateContext = ReturnType<typeof applyWorktreeRecordUpdates>

type VisibleTabType = 'agent-session' | 'browser' | 'terminal' | 'editor'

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

export function windowSelection({ state }: ActiveStateContext) {
  return {
    terminal: state.activeTabId,
    browser: state.activeBrowserTabId,
    file: state.activeFileId,
    type: state.activeTabType
  }
}

/** The selection that matches the tab the group shows once the frame is applied. */
export function selectionOfShownTab(context: ActiveStateContext, activeGroupId: string | null) {
  const {
    state,
    worktreeId,
    nextOpenFiles: openFiles,
    nextTabsByWorktree: tabsByWorktree,
    nextBrowserTabsByWorktree: browserTabsByWorktree,
    nextGroupsByWorktree: groupsByWorktree,
    nextUnifiedTabsByWorktree: unifiedTabsByWorktree
  } = context
  const surface = deriveActiveSurfaceForWorktree(
    createDraftOverlay(state, {
      openFiles,
      tabsByWorktree,
      browserTabsByWorktree,
      groupsByWorktree,
      unifiedTabsByWorktree
    }),
    worktreeId,
    activeGroupId
  )
  return {
    terminal: surface.activeTabId,
    browser: surface.activeBrowserTabId,
    file: surface.activeFileId,
    type: surface.activeTabType
  }
}

/** A reload restores only the front tab's place, so its group decides what this frame shows there. */
function fillsRestoredFrontTab(
  {
    state,
    worktreeId,
    honorSnapshotActiveFocus,
    currentVisibleStructuredTabId,
    currentGroups,
    currentUnifiedTabs,
    nextGroups,
    nextUnifiedTabs
  }: ActiveStateContext,
  activeGroupId: string | null
): boolean {
  // A chat found in front is already the selection below.
  if (honorSnapshotActiveFocus || currentVisibleStructuredTabId !== null) {
    return false
  }
  const frontGroupId = state.activeGroupIdByWorktree[worktreeId]
  const frontTabId = currentGroups.find((group) => group.id === frontGroupId)?.activeTabId
  if (!frontTabId || currentUnifiedTabs.some((tab) => tab.id === frontTabId)) {
    return false
  }
  const shownTabId = nextGroups?.find((group) => group.id === activeGroupId)?.activeTabId
  return nextUnifiedTabs?.some((tab) => tab.id === shownTabId) === true
}

/** The workspace's own and, when it is on screen, the window's selection after its host's frame. */
export function selectionAfterFrame(context: ActiveStateContext, activeGroupId: string | null) {
  const {
    state,
    snapshot,
    worktreeId,
    nextTerminalTabs,
    nextWorktreeOpenFileIds,
    honorSnapshotActiveFocus,
    intentMirroredAgent,
    currentVisibleStructuredTabId,
    nextActiveTerminalId,
    nextActiveBrowserWorkspaceId,
    nextActiveEditorFileId,
    intentTerminalId
  } = context
  if (fillsRestoredFrontTab(context, activeGroupId)) {
    const workspace = selectionOfShownTab(context, activeGroupId)
    return {
      workspace,
      shown: state.activeWorktreeId === worktreeId ? workspace : windowSelection(context)
    }
  }
  const visibleTabType =
    (honorSnapshotActiveFocus ? visibleTypeOfIntent(context) : null) ??
    visibleTypeStillShown(context) ??
    visibleTypeOnHost(context) ??
    fallbackVisibleType(context)
  const workspace = {
    terminal:
      intentTerminalId ??
      intentMirroredAgent?.unifiedTab.id ??
      currentVisibleStructuredTabId ??
      nextActiveTerminalId,
    browser: nextActiveBrowserWorkspaceId,
    file: nextActiveEditorFileId,
    type: visibleTabType
  }
  if (state.activeWorktreeId !== worktreeId) {
    return { workspace, shown: windowSelection(context) }
  }
  const currentActiveTerminalStillValid =
    state.activeTabId && (nextTerminalTabs ?? []).some((tab) => tab.id === state.activeTabId)
      ? state.activeTabId
      : null
  const currentActiveEditorStillValid =
    state.activeFileId && nextWorktreeOpenFileIds.has(state.activeFileId)
      ? state.activeFileId
      : null
  const shown = {
    terminal:
      intentTerminalId ??
      intentMirroredAgent?.unifiedTab.id ??
      (snapshot.activeTabType === 'terminal'
        ? nextActiveTerminalId
        : (currentActiveTerminalStillValid ?? nextActiveTerminalId)),
    browser: nextActiveBrowserWorkspaceId,
    file:
      snapshot.activeTabType === 'markdown' || snapshot.activeTabType === 'file'
        ? nextActiveEditorFileId
        : (currentActiveEditorStillValid ?? nextActiveEditorFileId),
    type: visibleTabType
  }
  return { workspace, shown }
}
