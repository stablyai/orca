import { translate } from '@/i18n/i18n'
import { isClientHostedBrowserSourcePage } from '@/lib/browser/palette/open-client-hosted-link-beside-page'
import { useAppStore } from '@/store/index'
import { closeBrowserTabWithReply } from './browser-tab-close-with-reply'
import { closeAndReply } from './browser-tab-layout-replies'
import {
  findBrowserTabWorktreeId,
  isBrowserWorkspaceOwnedByPairedServer,
  isDesktopRenderedBrowserTab,
  isViewedWorkspaceBrowserTab
} from './browser-request-workspace-owner'
import {
  ownWorkspaceEntries,
  ownWorkspaceValues
} from '@/lib/workspace/ownership/own-workspace-entries'

export type BrowserTabCloseRequest = {
  requestId: string
  tabId: string | null
  worktreeId?: string
  allowClientHosted?: boolean
  closeBatchId?: string
  closeDeadline?: number
}

function pairedServerWorkspaceError(): string {
  return translate(
    'browser.request.pairedServerWorkspace',
    "This workspace runs on a paired server. Use that server's browser tabs."
  )
}

export function handleBrowserTabCloseRequest(data: BrowserTabCloseRequest): void {
  try {
    if (data.closeDeadline !== undefined && Date.now() >= data.closeDeadline) {
      return
    }
    const store = useAppStore.getState()
    const explicitTargetId = data.tabId ?? null
    const replyBrowserTabNotFound = (tabId: string): void => {
      window.api.ui.replyTabClose({
        requestId: data.requestId,
        code: 'browser_tab_not_found',
        error: translate('auto.hooks.useIpcEvents.0e3cf53060', 'Browser tab {{value0}} not found', {
          value0: tabId
        })
      })
    }
    const closeWithReply = (worktreeId: string, workspaceId: string, pageId?: string): void =>
      closeBrowserTabWithReply({
        requestId: data.requestId,
        worktreeId,
        workspaceId,
        pageId,
        closeBatchId: data.closeBatchId,
        closeDeadline: data.closeDeadline
      })
    const tabToClose =
      explicitTargetId ??
      (data.worktreeId
        ? (store.activeBrowserTabIdByWorktree?.[data.worktreeId] ?? null)
        : store.activeBrowserTabId)
    if (!tabToClose) {
      window.api.ui.replyTabClose({
        requestId: data.requestId,
        error: translate('auto.hooks.useIpcEvents.a8d2bf8e9e', 'No active browser tab to close')
      })
      return
    }
    // A teammate's viewed workspace is theirs: a close here never reaches its tabs or pages.
    if (isViewedWorkspaceBrowserTab(store, tabToClose)) {
      replyBrowserTabNotFound(tabToClose)
      return
    }
    const closeWorktreeId = findBrowserTabWorktreeId(store, tabToClose)
    if (
      closeWorktreeId &&
      isBrowserWorkspaceOwnedByPairedServer(store, closeWorktreeId) &&
      !isDesktopRenderedBrowserTab(store, tabToClose) &&
      !(data.allowClientHosted === true && isClientHostedBrowserSourcePage(tabToClose))
    ) {
      window.api.ui.replyTabClose({
        requestId: data.requestId,
        error: pairedServerWorkspaceError()
      })
      return
    }
    // Resolve page IDs to workspace IDs for closeBrowserTab; page-close closes the workspace only for its last page.
    const isWorkspaceId = ownWorkspaceValues(store.browserTabsByWorktree)
      .flat()
      .some((ws) => ws.id === tabToClose)
    // A named initial page can share the workspace ID. A page batch never targets its siblings.
    if (!isWorkspaceId || data.closeBatchId) {
      const owningWorkspace = Object.entries(store.browserPagesByWorkspace).find(([, pages]) =>
        pages.some((p) => p.id === tabToClose)
      )
      if (owningWorkspace) {
        const [workspaceId, pages] = owningWorkspace
        const owningWorktreeId =
          ownWorkspaceEntries(store.browserTabsByWorktree).find(([, tabs]) =>
            tabs.some((tab) => tab.id === workspaceId)
          )?.[0] ?? null
        if (data.worktreeId && owningWorktreeId !== data.worktreeId) {
          replyBrowserTabNotFound(tabToClose)
          return
        }
        if (owningWorktreeId) {
          closeWithReply(owningWorktreeId, workspaceId, pages.length > 1 ? tabToClose : undefined)
          return
        }
        if (data.closeBatchId) {
          replyBrowserTabNotFound(tabToClose)
          return
        }
        closeAndReply(
          useAppStore.getState(),
          data.requestId,
          workspaceId,
          pages.length > 1 ? tabToClose : undefined
        )
        return
      }
    }
    if (data.closeBatchId) {
      replyBrowserTabNotFound(tabToClose)
      return
    }
    const owningWorktreeId =
      ownWorkspaceEntries(store.browserTabsByWorktree).find(([, tabs]) =>
        tabs.some((tab) => tab.id === tabToClose)
      )?.[0] ?? null
    if (owningWorktreeId) {
      if (data.worktreeId && owningWorktreeId !== data.worktreeId) {
        replyBrowserTabNotFound(tabToClose)
        return
      }
      closeWithReply(owningWorktreeId, tabToClose)
      return
    }
    if (explicitTargetId) {
      replyBrowserTabNotFound(explicitTargetId)
      return
    }
    closeAndReply(useAppStore.getState(), data.requestId, tabToClose)
  } catch (err) {
    window.api.ui.replyTabClose({
      requestId: data.requestId,
      error: err instanceof Error ? err.message : 'Tab close failed'
    })
  }
}
