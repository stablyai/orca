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

function drawsFirstTab({ currentGroups, nextGroups }: WorktreeRecordsContext): boolean {
  return (
    currentGroups.every((group) => group.tabOrder.length === 0) &&
    nextGroups?.some((group) => group.tabOrder.length > 0) === true
  )
}

/** The host names no tab to select, so a paired desktop's page its group shows is the selection. */
export function selectsPairedDesktopPage(
  { nextActiveUnifiedTabId, nextGroups, nextUnifiedTabs, nextBrowserTabs }: WorktreeRecordsContext,
  activeGroupId: string | null
): boolean {
  if (nextActiveUnifiedTabId !== null) {
    return false
  }
  const shownTabId = nextGroups?.find((group) => group.id === activeGroupId)?.activeTabId
  const shownTab = nextUnifiedTabs?.find((tab) => tab.id === shownTabId)
  return (
    nextBrowserTabs?.some((tab) => tab.isPairedDesktopPage && tab.id === shownTab?.entityId) ===
    true
  )
}

/** The workspace's own and, when it is on screen, the window's selection after a paired desktop's
 *  frame. They can differ, so each is decided separately: as it was, unless the frame took its
 *  active browser tab away, brought the workspace's first tab or left only a paired page to show.
 *  Then the group's active tab follows it. */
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
  const isTakenAway = (id: string | null) =>
    currentBrowserTabs.some((tab) => tab.id === id) &&
    !nextBrowserTabs?.some((tab) => tab.id === id)
  const windowLosesTab = isActiveWorktree && isTakenAway(shown.browser)
  const workspaceLosesTab =
    isTakenAway(workspace.browser) || (workspace.browser === null && windowLosesTab)
  const followsGroup = drawsFirstTab(context) || selectsPairedDesktopPage(context, activeGroupId)
  if (!windowLosesTab && !workspaceLosesTab && !followsGroup) {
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
  if (followsGroup) {
    return { workspace: successor, shown: isActiveWorktree ? successor : shown }
  }
  const workspaceType = workspace.type ?? (isActiveWorktree ? shown.type : null)
  const workspaceAfterLoss = workspaceType === 'browser' ? successor : { ...workspace, browser }
  const shownAfterLoss = shown.type === 'browser' ? successor : { ...shown, browser }
  return {
    workspace: workspaceLosesTab ? workspaceAfterLoss : workspace,
    shown: windowLosesTab ? shownAfterLoss : shown
  }
}
