import { hasUnsentBrowserNotes } from '@/store/slices/browser/annotations/browser-page-annotation'
import { flushRemovalPendingEdits } from '@/components/editor/save/flush/removal-unsaved-editor-files'
import { hasUnsavedEditorDraft } from '@/store/slices/editor/buffers/editor-draft-state'
import { isEditorTabContentType } from '@/store/slices/editor/tabs/editor-tab-content-type'
import {
  afterPendingTabs,
  isPendingTab
} from '@/runtime/workspace-layout/intents/layout-owner-pending-tabs'
import { isLocalSessionTabCloseOwned } from '@/runtime/web-session-tabs-sync/closing/local-session-tab-close-owner'
import { closeMobileSessionTabInStore } from '@/runtime/web-session-tabs-sync/closing/mobile-session-tab-close'
import {
  SESSION_TAB_CLOSE_CANCELED_ERROR,
  SESSION_TAB_CLOSE_FAILED_ERROR,
  SESSION_TAB_NOT_FOUND_ERROR,
  SESSION_TAB_CLOSE_TIMEOUT_ERROR
} from '../../../../../shared/workspace-layout/client-views/session-tab-close'
import {
  guardPinnedTabClose,
  isUnifiedTabPinned,
  resolvePinnedTabLabel
} from '../../../store/slices/tabs/closing/pinned-tab-close-guard'
import { useAppStore } from '../../../store/index'
import type { RuntimeMobileSessionTabMove } from '../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import {
  dropTabThroughLayoutOwner,
  type TabDrop
} from '@/runtime/workspace-layout/commands/tab-group-layout-owner-commands'
import { resolveBrowserSessionTabTarget } from '../browser/browser-session-tab-target'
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
    window.api.ui.onSessionTabCloseRequest(({ requestId, tabId, worktreeId, expiresAt, force }) => {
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
      const closeAndRespond = async (): Promise<void> => {
        if (expiresAt !== undefined && Date.now() >= expiresAt) {
          respond(SESSION_TAB_CLOSE_TIMEOUT_ERROR)
          return
        }
        try {
          if (browserTarget) {
            useAppStore.getState().closeBrowserTab(browserTarget.workspaceId)
            respond()
            return
          }
          if (force !== true && hasTargetUnsavedEditorDraft(worktreeId, localTabId)) {
            respond('editor_tab_has_unsaved_draft')
            return
          }
          const currentStore = useAppStore.getState()
          const { targetTabIds, targetEntityIds } = collectCloseTarget(
            currentStore,
            worktreeId,
            localTabId
          )
          const closed = closeMobileSessionTabInStore(currentStore, worktreeId, localTabId, {
            preserveUnsavedDraft: force !== true
          })
          if (!closed) {
            respond(SESSION_TAB_NOT_FOUND_ERROR)
            return
          }
          let anyRefused = false
          for (let ids = targetTabIds; ids.length > 0; ids = ids.filter(isPendingTab)) {
            const outcomes = await new Promise<(string | null)[]>((resolve) =>
              afterPendingTabs(ids, resolve)
            )
            if (outcomes.some((outcome) => outcome === null)) {
              anyRefused = true
            }
          }
          if (expiresAt !== undefined && Date.now() >= expiresAt) {
            respond(SESSION_TAB_CLOSE_TIMEOUT_ERROR)
            return
          }
          const nextState = useAppStore.getState()
          const nextTabs = nextState.unifiedTabsByWorktree[worktreeId] ?? []
          const targetTabIdSet = new Set(targetTabIds)
          const stillOpen =
            targetTabIds.length > 0
              ? nextTabs.some((tab) => targetTabIdSet.has(tab.id))
              : nextState.openFiles.some(
                  (file) => file.worktreeId === worktreeId && file.id === localTabId
                )
          if (anyRefused || stillOpen) {
            respond(
              force !== true &&
                [...targetEntityIds].some((id) => hasUnsavedEditorDraft(nextState, id))
                ? 'editor_tab_has_unsaved_draft'
                : SESSION_TAB_CLOSE_FAILED_ERROR
            )
            return
          }
          respond()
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
      if (force === true) {
        void closeAndRespond()
        return
      }
      if (!browserTarget && hasTargetUnsavedEditorDraft(worktreeId, localTabId)) {
        respond('editor_tab_has_unsaved_draft')
        return
      }
      const visibleId = browserTarget?.workspaceId ?? localTabId
      cancelConfirmation = guardPinnedTabClose({
        isPinned: isUnifiedTabPinned(store, worktreeId, visibleId),
        tabLabel: resolvePinnedTabLabel(store, worktreeId, visibleId),
        onClose: () => {
          void closeAndRespond()
        },
        onCancel: () => respond(SESSION_TAB_CLOSE_CANCELED_ERROR),
        unsentNotes: browserTarget ? hasUnsentBrowserNotes(store, browserTarget.workspaceId) : false
      })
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

function collectCloseTarget(
  store: ReturnType<typeof useAppStore.getState>,
  worktreeId: string,
  localTabId: string
): { targetTabIds: string[]; targetEntityIds: Set<string> } {
  const workspaceTabs = store.unifiedTabsByWorktree[worktreeId] ?? []
  const exactTab = workspaceTabs.find((tab) => tab.id === localTabId)
  if (exactTab) {
    return {
      targetTabIds: [exactTab.id],
      targetEntityIds: new Set([localTabId, exactTab.entityId])
    }
  }
  const matchingTabs = workspaceTabs.filter(
    (tab) => tab.entityId === localTabId && isEditorTabContentType(tab.contentType)
  )
  return {
    targetTabIds: matchingTabs.map((tab) => tab.id),
    targetEntityIds: new Set([localTabId, ...matchingTabs.map((tab) => tab.entityId)])
  }
}

function hasTargetUnsavedEditorDraft(worktreeId: string, localTabId: string): boolean {
  const current = useAppStore.getState()
  const { targetEntityIds } = collectCloseTarget(current, worktreeId, localTabId)
  flushRemovalPendingEdits(current, targetEntityIds)
  const latest = useAppStore.getState()
  return [...targetEntityIds].some((id) => hasUnsavedEditorDraft(latest, id))
}
