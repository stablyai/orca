import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store/index'
import { closeAndReply } from './browser-tab-layout-replies'
import { hasUnsentBrowserNotes } from '@/store/slices/browser/annotations/browser-page-annotation'
import {
  guardPinnedTabClose,
  isUnifiedTabPinned,
  resolvePinnedTabLabel
} from '@/store/slices/tabs/closing/pinned-tab-close-guard'

/** Closes a browser tab, or one page of it, for a CLI or extension request once the user allows it, then replies to main. */
export function closeBrowserTabWithReply(params: {
  requestId: string
  closeBatchId?: string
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
  const pinned = isUnifiedTabPinned(state, worktreeId, workspaceId)
  const batch =
    params.closeBatchId && unsentNotes && !pinned
      ? { id: params.closeBatchId, worktreeId, count: 1 }
      : undefined
  const pages = state.browserPagesByWorkspace[workspaceId]
  const targets = batch
    ? (pageId ? [pageId] : pages.map((page) => page.id)).map((id) => ({
        id,
        notes: state.browserAnnotationsByPageId[id]
      }))
    : undefined
  const cancel = (): void =>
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
    })
  guardPinnedTabClose({
    isPinned: !pageId && pinned,
    batch,
    tabLabel: resolvePinnedTabLabel(state, worktreeId, workspaceId),
    onClose: () => {
      const latest = useAppStore.getState()
      if (targets) {
        // Consent covers only the requested pages and the notes present when they joined the prompt.
        const current = latest.browserPagesByWorkspace[workspaceId] ?? []
        if (
          (!pageId && current.length !== targets.length) ||
          isUnifiedTabPinned(latest, worktreeId, workspaceId) ||
          !latest.browserTabsByWorktree[worktreeId]?.some((tab) => tab.id === workspaceId) ||
          targets.some(
            ({ id, notes }) =>
              !current.some((page) => page.id === id) ||
              latest.browserAnnotationsByPageId[id] !== notes
          )
        ) {
          cancel()
          return
        }
      }
      // Siblings may have closed while the prompt was open; the last page closes its tab.
      closeAndReply(
        useAppStore.getState(),
        requestId,
        workspaceId,
        pageId && (latest.browserPagesByWorkspace[workspaceId]?.length ?? 0) > 1
          ? pageId
          : undefined
      )
    },
    onCancel: cancel,
    unsentNotes
  })
}
