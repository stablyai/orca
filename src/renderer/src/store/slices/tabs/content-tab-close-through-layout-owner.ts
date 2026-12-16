// Main decides content closes; its frame picks what the group shows next, then cleanup runs, preserving refused tabs and notifying close waiters.

import type { Tab } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import { sendLayoutApply } from '@/runtime/workspace-layout/commands/layout-apply-send'
import {
  afterPendingTab,
  beginPendingTab,
  isPendingTab,
  isTabClosePending
} from '@/runtime/workspace-layout/intents/layout-owner-pending-tabs'
import type { AppState } from '../../types'
import { isEditorTabContentType } from '../editor/tabs/editor-tab-content-type'

/** Tab kinds whose close main decides; a terminal's goes through its own close. */
export function closesThroughLayoutOwner(contentType: Tab['contentType']): boolean {
  return (
    isEditorTabContentType(contentType) ||
    contentType === 'browser' ||
    contentType === 'agent-session' ||
    contentType === 'room' ||
    contentType === 'simulator'
  )
}

/** Suggest a neighbor only when closing the visible tab. */
function shownTabSuccessor(
  state: AppState,
  tab: Pick<Tab, 'id' | 'worktreeId' | 'groupId'>,
  nextActiveTabId: string | null
): { nextActiveTabId?: string } {
  const group = state.groupsByWorktree[tab.worktreeId]?.find((entry) => entry.id === tab.groupId)
  return group?.activeTabId === tab.id &&
    nextActiveTabId &&
    nextActiveTabId !== tab.id &&
    group.tabOrder.includes(nextActiveTabId)
    ? { nextActiveTabId }
    : {}
}

/** The layout frame already chose the tab. Refresh the focused group without changing that choice. */
function refreshFocusedGroup(get: () => AppState, tab: Pick<Tab, 'id' | 'worktreeId'>): void {
  const state = get()
  const worktreeId = tab.worktreeId
  if ((state.unifiedTabsByWorktree[worktreeId] ?? []).some((entry) => entry.id === tab.id)) {
    return
  }
  const activeGroupId = state.activeGroupIdByWorktree[worktreeId]
  if (activeGroupId) {
    state.focusGroup(worktreeId, activeGroupId)
  }
}

/** Tabs whose twin close main answered as today, while today's close runs. */
const closingAsToday = new Set<string>()

export type ContentTabClose = {
  /** The tab its group shows next, picked before the close: today's close shows it, and main's frame
   *  does when the closing tab is the one shown and nothing newer was chosen. */
  nextActiveTabId: string | null
  /** Today's close, for a twin main may route to a paired server. */
  closeHere: () => void
  /** Why a browser tab closes: a cleanup close stays off main's reopen list. */
  recordClose?: 'user' | 'cleanup'
  /** A browser tab's shown page, for main's reopen list. */
  closedPageUrl?: string
  /** The window's own cleanup once main's frame dropped the tab, before the selection moves. */
  closed?: () => void
  /** Lands an emptied active worktree on the welcome screen; true when it did. */
  landIfEmptied?: () => boolean
}

/** Return false for kinds/layouts main does not own, allowing caller-local close. */
export function closeContentTabThroughLayoutOwner(
  get: () => AppState,
  tab: Pick<Tab, 'id' | 'entityId' | 'worktreeId' | 'groupId' | 'contentType'>,
  close: ContentTabClose
): boolean {
  // Today's close of a twin's tab closes its tab-bar entry as today too.
  if (!closesThroughLayoutOwner(tab.contentType) || closingAsToday.has(tab.id)) {
    return false
  }
  // A repeat close joins the one in flight; its waiters (closeFile's cleanup) stay on it.
  if (isTabClosePending(tab.id)) {
    return true
  }
  // A close of a tab still opening goes once main answered the open.
  if (isPendingTab(tab.id)) {
    afterPendingTab(tab.id, () => {
      const drawn = get().unifiedTabsByWorktree[tab.worktreeId]?.find((e) => e.id === tab.id)
      if (drawn) {
        closeContentTabThroughLayoutOwner(get, drawn, close)
      }
    })
    return true
  }
  const settle = beginPendingTab(tab.id, tab.worktreeId, tab.entityId, {
    kind: 'close',
    ...shownTabSuccessor(get(), tab, close.nextActiveTabId)
  })
  const dropped = (): void => {
    // Waiters first: a closeFile's content cleanup must not undo the selection.
    settle(tab.id)
    close.closed?.()
    if (!close.landIfEmptied?.()) {
      refreshFocusedGroup(get, tab)
    }
  }
  const closeAsToday = (): void => {
    closingAsToday.add(tab.id)
    let closedId: string | null = null
    try {
      close.closeHere()
      closedId = tab.id
    } finally {
      closingAsToday.delete(tab.id)
      settle(closedId)
    }
  }
  const sent = sendLayoutApply(
    get(),
    tab.worktreeId,
    {
      type: 'closeTabs',
      tabIds: [tab.id],
      ...(close.recordClose ? { recordClose: close.recordClose } : {}),
      ...(close.closedPageUrl ? { closedPageUrl: close.closedPageUrl } : {})
    },
    {
      apply: (result) => {
        if (result.closed?.includes(tab.id) ?? true) {
          dropped()
        } else {
          settle(null)
        }
      },
      asToday: closeAsToday,
      // Treat missing held tabs/workspaces as already closed; never-held workspaces remain window-owned.
      refused: (code) => {
        const shows = get().unifiedTabsByWorktree[tab.worktreeId]?.some((e) => e.id === tab.id)
        if ((code === 'tab_not_found' || code === 'workspace_not_found') && !shows) {
          dropped()
        } else if (code === 'workspace_not_found') {
          closeAsToday()
        } else {
          settle(null)
        }
      }
    }
  )
  if (!sent) {
    settle(null)
  }
  return sent
}
