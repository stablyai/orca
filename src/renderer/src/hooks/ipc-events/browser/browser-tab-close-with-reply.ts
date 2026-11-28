import { translate } from '@/i18n/i18n'
import { useAppStore } from '../../../store/index'
import { afterPendingTab } from '@/runtime/workspace-layout/intents/layout-owner-pending-tabs'
import { hasUnsentBrowserNotes } from '@/store/slices/browser/annotations/browser-page-annotation'
import {
  guardPinnedTabClose,
  isUnifiedTabPinned,
  resolvePinnedTabLabel
} from '../../../store/slices/tabs/closing/pinned-tab-close-guard'

/** Closes a browser tab, or one page of it, for a CLI or extension request once the user allows it, then replies to main. */
export function closeBrowserTabWithReply(params: {
  requestId: string
  worktreeId: string
  workspaceId: string
  /** Closes only this page, so the tab's pin does not guard it; its notes do. */
  pageId?: string
}): void {
  const { requestId, worktreeId, workspaceId, pageId } = params
  const state = useAppStore.getState()
  const unsentNotes = pageId
    ? (state.browserAnnotationsByPageId[pageId]?.length ?? 0) > 0
    : hasUnsentBrowserNotes(state, workspaceId)
  const closedId = pageId ?? workspaceId
  guardPinnedTabClose({
    isPinned: !pageId && isUnifiedTabPinned(state, worktreeId, workspaceId),
    tabLabel: resolvePinnedTabLabel(state, worktreeId, workspaceId),
    onClose: () => {
      const latest = useAppStore.getState()
      // Siblings may have closed while the prompt was open; the last page closes its tab.
      closeAndReply(
        requestId,
        workspaceId,
        pageId && (latest.browserPagesByWorkspace[workspaceId]?.length ?? 0) > 1
          ? pageId
          : undefined
      )
    },
    onCancel: () =>
      window.api.ui.replyTabClose({
        requestId,
        error: unsentNotes
          ? translate(
              'auto.hooks.useIpcEvents.unsent_notes_close_canceled',
              'Browser tab {{value0}} has unsent notes, and the user kept it open',
              { value0: closedId }
            )
          : translate('auto.hooks.useIpcEvents.2f6637fe6c', 'Browser tab {{value0}} is pinned', {
              value0: closedId
            })
      }),
    unsentNotes
  })
}

/** The code a refused close answers, as a paired desktop reads it. */
const CLOSE_REFUSED_CODE = 'browser_tab_close_refused'

/**
 * Closes the tab, or one page of it, and answers once main's layout dropped it, so the frame
 * main's reply names no longer shows it; a close main refused answers an error.
 */
export function closeAndReply(requestId: string, workspaceId: string, pageId?: string): void {
  const state = useAppStore.getState()
  const tabBarId = Object.values(state.unifiedTabsByWorktree)
    .flat()
    .find((tab) => tab.contentType === 'browser' && tab.entityId === workspaceId)?.id
  if (pageId) {
    state.closeBrowserPage(pageId)
  } else {
    state.closeBrowserTab(workspaceId)
  }
  // Not pending (today's path, or no tab-bar entry): it closed as it was asked.
  afterPendingTab(pageId ?? tabBarId ?? workspaceId, (outcome) =>
    window.api.ui.replyTabClose(
      outcome === null ? { requestId, error: CLOSE_REFUSED_CODE } : { requestId }
    )
  )
}
