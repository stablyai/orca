import { deriveActiveSurfaceForWorktree } from '../../../store/slices/tabs/tabs-surface'
import type { applyWorktreeRecordUpdates } from './apply-worktree-records'

type WorktreeRecordsContext = ReturnType<typeof applyWorktreeRecordUpdates>

/** The active group stays, even unset, unless the frame's last page there took the group with it. */
export function pairedDesktopFrameKeepsActiveGroup(context: WorktreeRecordsContext): boolean {
  const { state, worktreeId, currentGroups, nextGroups } = context
  const activeGroupId = state.activeGroupIdByWorktree[worktreeId]
  return (
    currentGroups.length > 0 &&
    (!currentGroups.some((group) => group.id === activeGroupId) ||
      nextGroups?.some((group) => group.id === activeGroupId) === true)
  )
}

/** The workspace's own and, when it is on screen, the window's selection after a paired desktop's
 *  frame: as they were, unless the frame took the active browser tab away. Then the group's active
 *  tab follows it. */
export function selectionAfterPairedDesktopFrame(
  context: WorktreeRecordsContext,
  activeGroupId: string | null
) {
  const { state, worktreeId, currentBrowserTabs, nextBrowserTabs } = context
  const isActiveWorktree = state.activeWorktreeId === worktreeId
  const workspace = {
    terminal: state.activeTabIdByWorktree[worktreeId] ?? null,
    browser: state.activeBrowserTabIdByWorktree[worktreeId] ?? null,
    file: state.activeFileIdByWorktree[worktreeId] ?? null,
    type: state.activeTabTypeByWorktree[worktreeId]
  }
  const shown = {
    terminal: state.activeTabId,
    browser: state.activeBrowserTabId,
    file: state.activeFileId,
    type: state.activeTabType
  }
  const activeBrowserId = workspace.browser ?? (isActiveWorktree ? shown.browser : null)
  if (
    !currentBrowserTabs.some((tab) => tab.id === activeBrowserId) ||
    nextBrowserTabs?.some((tab) => tab.id === activeBrowserId)
  ) {
    return { workspace, shown }
  }
  const {
    nextBrowserTabsByWorktree: browserTabsByWorktree,
    nextGroupsByWorktree: groupsByWorktree,
    nextUnifiedTabsByWorktree: unifiedTabsByWorktree
  } = context
  const surface = deriveActiveSurfaceForWorktree(
    { ...state, browserTabsByWorktree, groupsByWorktree, unifiedTabsByWorktree },
    worktreeId,
    activeGroupId
  )
  const browser = surface.activeBrowserTabId
  const successor = {
    terminal: surface.activeTabId,
    browser,
    file: surface.activeFileId,
    type: surface.activeTabType
  }
  const showsBrowser = (workspace.type ?? (isActiveWorktree ? shown.type : null)) === 'browser'
  return {
    workspace: showsBrowser ? successor : { ...workspace, browser },
    shown: !isActiveWorktree ? shown : showsBrowser ? successor : { ...shown, browser }
  }
}
