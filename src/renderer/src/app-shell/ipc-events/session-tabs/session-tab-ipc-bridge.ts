import { hasUnsentBrowserNotes } from '@/store/slices/browser/annotations/browser-page-annotation'
import { isLocalSessionTabCloseOwned } from '@/runtime/web-session-tabs-sync/closing/local-session-tab-close-owner'
import {
  checkUnsavedTextOfSessionTab,
  closeMobileSessionTabInStore
} from '@/runtime/web-session-tabs-sync/closing/mobile-session-tab-close'
import {
  EDITOR_TAB_UNSAVED_DRAFT_ERROR,
  SESSION_TAB_CLOSE_CANCELED_ERROR,
  SESSION_TAB_CLOSE_FAILED_ERROR,
  SESSION_TAB_NOT_FOUND_ERROR,
  SESSION_TAB_CLOSE_PINNED_ERROR,
  SESSION_TAB_CLOSE_TIMEOUT_ERROR
} from '../../../../../shared/workspace-layout/client-views/session-tab-close'
import {
  guardPinnedTabClose,
  isUnifiedTabPinned,
  resolvePinnedTabLabel,
  shouldConfirmPinnedTabClose
} from '@/store/slices/tabs/closing/pinned-tab-close-guard'
import { useAppStore } from '@/store/index'
import type { RuntimeMobileSessionTabMove } from '../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import {
  dropTabThroughLayoutOwner,
  type TabDrop
} from '@/runtime/workspace-layout/commands/tab-group-layout-owner-commands'
import { resolveBrowserSessionTabTarget } from '@/app-shell/ipc-events/browser/browser-session-tab-target'
import { closeBrowserTabInLayout } from '@/app-shell/ipc-events/browser/browser-tab-layout-replies'
import { resolveWindowTabIdForHostTab } from './host-session-tab-target'
import { moveTerminalPaneToNewTabForClient } from '@/components/terminal-pane/layout/detach/terminal-pane-move-request-routing'

export function registerSessionTabIpcBridge(unsubs: (() => void)[]): void {
  unsubs.push(
    window.api.ui.onCloseSessionTab(({ tabId, worktreeId }) => {
      if (isLocalSessionTabCloseOwned(worktreeId, tabId)) {
        return
      }
      const localTabId = resolveWindowTabIdForHostTab(worktreeId, tabId)
      const store = useAppStore.getState()
      const browserTarget = resolveBrowserSessionTabTarget(store, worktreeId, localTabId)
      if (browserTarget) {
        guardPinnedTabClose({
          isPinned: isUnifiedTabPinned(store, worktreeId, browserTarget.workspaceId),
          tabLabel: resolvePinnedTabLabel(store, worktreeId, browserTarget.workspaceId),
          onClose: () => useAppStore.getState().closeBrowserTab(browserTarget.workspaceId),
          unsentNotes: hasUnsentBrowserNotes(store, browserTarget.workspaceId)
        })
        return
      }
      guardPinnedTabClose({
        isPinned: isUnifiedTabPinned(store, worktreeId, localTabId),
        tabLabel: resolvePinnedTabLabel(store, worktreeId, localTabId),
        onClose: () => {
          const currentStore = useAppStore.getState()
          closeMobileSessionTabInStore(currentStore, worktreeId, localTabId)
        }
      })
    })
  )

  unsubs.push(
    window.api.ui.onSessionTabCloseRequest((request) => {
      const { requestId, tabId, worktreeId, expiresAt, force, pinConfirmed } = request
      const localTabId = resolveWindowTabIdForHostTab(worktreeId, tabId)
      const store = useAppStore.getState()
      const browserTarget = resolveBrowserSessionTabTarget(store, worktreeId, localTabId)
      let cancelConfirmation: (() => void) | undefined
      let timeout: ReturnType<typeof setTimeout> | undefined
      let settled = false
      const respond = (error?: string): void => {
        if (settled) {
          return
        }
        settled = true
        if (timeout !== undefined) {
          clearTimeout(timeout)
        }
        window.api.ui.respondSessionTabClose({ requestId, ...(error ? { error } : {}) })
      }
      if (expiresAt !== undefined) {
        timeout = setTimeout(
          () => {
            cancelConfirmation?.()
            respond(SESSION_TAB_CLOSE_TIMEOUT_ERROR)
          },
          Math.max(0, expiresAt - Date.now())
        )
      }
      const closeAndRespond = (): void => {
        if (expiresAt !== undefined && Date.now() >= expiresAt) {
          respond(SESSION_TAB_CLOSE_TIMEOUT_ERROR)
          return
        }
        try {
          if (browserTarget) {
            // Once confirmed, main's reply deadline bounds the wait for the layout.
            clearTimeout(timeout)
            closeBrowserTabInLayout(useAppStore.getState(), browserTarget.workspaceId, (closed) =>
              respond(closed ? undefined : SESSION_TAB_CLOSE_FAILED_ERROR)
            )
            return
          }
          const closed = closeMobileSessionTabInStore(
            useAppStore.getState(),
            worktreeId,
            localTabId
          )
          respond(closed ? undefined : SESSION_TAB_NOT_FOUND_ERROR)
        } catch (error) {
          respond(error instanceof Error ? error.message : SESSION_TAB_CLOSE_FAILED_ERROR)
        }
      }
      if (isLocalSessionTabCloseOwned(worktreeId, tabId)) {
        respond(
          expiresAt !== undefined && Date.now() >= expiresAt
            ? SESSION_TAB_CLOSE_TIMEOUT_ERROR
            : undefined
        )
        return
      }
      const visibleId = browserTarget?.workspaceId ?? localTabId
      const pinConsent = pinConfirmed ?? force
      if (
        !browserTarget &&
        !pinConsent &&
        isUnifiedTabPinned(store, worktreeId, visibleId) &&
        shouldConfirmPinnedTabClose(store)
      ) {
        respond(SESSION_TAB_CLOSE_PINNED_ERROR)
        return
      }
      const closeUnlessPinned = (): void => {
        const currentStore = useAppStore.getState()
        const isPinned = !pinConsent && isUnifiedTabPinned(currentStore, worktreeId, visibleId)
        const unsentNotes = browserTarget
          ? hasUnsentBrowserNotes(currentStore, browserTarget.workspaceId)
          : false
        // Whoever asked may be away from this window, so its pin dialog could wait unseen.
        if (!unsentNotes && isPinned && shouldConfirmPinnedTabClose(currentStore)) {
          respond(SESSION_TAB_CLOSE_PINNED_ERROR)
          return
        }
        cancelConfirmation = guardPinnedTabClose({
          isPinned,
          tabLabel: resolvePinnedTabLabel(currentStore, worktreeId, visibleId),
          onClose: closeAndRespond,
          onCancel: () => respond(SESSION_TAB_CLOSE_CANCELED_ERROR),
          unsentNotes
        })
      }
      if (browserTarget || force) {
        closeUnlessPinned()
        return
      }
      // Whoever asked may be away from this window, so its Save dialog could wait unseen.
      checkUnsavedTextOfSessionTab(localTabId, (holdsUnsavedText) =>
        holdsUnsavedText ? respond(EDITOR_TAB_UNSAVED_DRAFT_ERROR) : closeUnlessPinned()
      )
    })
  )

  unsubs.push(
    window.api.ui.onMoveSessionTab((move) => {
      const { tabId, targetGroupId } = move
      // Main owns moves; whole-order changes use the reorder path that records equivalent main moves.
      if (move.kind !== 'reorder' && dropTabThroughLayoutOwner(move.worktreeId, tabDropOf(move))) {
        return
      }
      const store = useAppStore.getState()
      if (move.kind === 'reorder') {
        store.reorderUnifiedTabs(
          targetGroupId,
          move.tabOrder.map((id) => resolveWindowTabIdForHostTab(move.worktreeId, id)),
          { projectedMoveTabId: resolveWindowTabIdForHostTab(move.worktreeId, tabId) }
        )
        return
      }
      store.dropUnifiedTab(tabId, {
        groupId: targetGroupId,
        ...(move.kind === 'move-to-group' ? { index: move.index } : {}),
        ...(move.kind === 'split' ? { splitDirection: move.splitDirection } : {})
      })
    })
  )

  registerTerminalPaneMoveRequests(unsubs)
}

/** Moves a client's pane in this window, which owns the layout, and answers main with the result. */
function registerTerminalPaneMoveRequests(unsubs: (() => void)[]): void {
  const { onTerminalPaneMoveToNewTabRequest, replyTerminalPaneMoveToNewTab } = window.api.ui
  // Why: during an in-place renderer reload an older preload can linger; keep this listener additive at that seam.
  if (!onTerminalPaneMoveToNewTabRequest || !replyTerminalPaneMoveToNewTab) {
    return
  }
  unsubs.push(
    onTerminalPaneMoveToNewTabRequest(({ requestId, ...move }) => {
      void moveTerminalPaneToNewTabForClient({
        ...move,
        sourceTabId: resolveWindowTabIdForHostTab(move.worktreeId, move.sourceTabId)
      }).then((result) => replyTerminalPaneMoveToNewTab({ requestId, result }))
    })
  )
}

function tabDropOf(move: Exclude<RuntimeMobileSessionTabMove, { kind: 'reorder' }>): TabDrop {
  const { tabId, targetGroupId: groupId } = move
  if (move.kind === 'split') {
    return { kind: 'split', tabId, groupId, direction: move.splitDirection }
  }
  return { kind: 'move', tabId, groupId, index: move.index }
}
