import { translate } from '@/i18n/i18n'
import { isClientHostedBrowserSourcePage } from '@/lib/browser/palette/open-client-hosted-link-beside-page'
import { useAppStore } from '../../../store/index'
import { closeBrowserTabWithReply } from './browser-tab-close-with-reply'
import { closeAndReply } from './browser-tab-layout-replies'
import {
  afterPendingTab,
  isTabOpenPending,
  takeRefusedTabOpen
} from '@/runtime/workspace-layout/intents/layout-owner-pending-tabs'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../../shared/workspace-layout/layout-owner-switch'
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

/** A close this window cannot confirm: main may still show the tab, so it is no "not found". */
const CLOSE_UNCONFIRMED_ERROR = 'browser_tab_close_unconfirmed'

export type BrowserTabCloseRequest = {
  requestId: string
  tabId: string | null
  worktreeId?: string
  allowClientHosted?: boolean
  /** Main cancels a tab it asked to open and gave up on: "not found" frees the page's mark. */
  cancelsOpen?: boolean
}

function pairedServerWorkspaceError(): string {
  return translate(
    'browser.request.pairedServerWorkspace',
    "This workspace runs on a paired server. Use that server's browser tabs."
  )
}

export function handleBrowserTabCloseRequest(data: BrowserTabCloseRequest): void {
  // A tab main's layout is still opening is not in the store yet: answer once that open settles.
  const openingTabId = data.tabId
  if (openingTabId && isTabOpenPending(openingTabId)) {
    afterPendingTab(openingTabId, (outcome, unconfirmed) => {
      // Main may hold the tab without this window seeing it: its call failed, it refused the open
      // as the id was taken, or it took the open but its frame never came (the stream ended or
      // main restarted). "Not found" here would let main forget the page's mark as the tab appears.
      const unseen =
        outcome !== null && !findBrowserTabWorktreeId(useAppStore.getState(), openingTabId)
      if (unconfirmed || unseen) {
        window.api.ui.replyTabClose({ requestId: data.requestId, error: CLOSE_UNCONFIRMED_ERROR })
        return
      }
      handleBrowserTabCloseRequest(data)
    })
    return
  }
  try {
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
      closeBrowserTabWithReply({ requestId: data.requestId, worktreeId, workspaceId, pageId })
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
    if (!isWorkspaceId) {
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
        closeAndReply(
          useAppStore.getState(),
          data.requestId,
          workspaceId,
          pages.length > 1 ? tabToClose : undefined
        )
        return
      }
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
      // Main's layout may hold a tab this window has not drawn (its frame never came, the call
      // failed, the id was taken, or its workspace was deleted or retired before the open
      // settled), so a cancel is "not found" only once main refused the open in a way that shows
      // no tab holds the id. Any other tab this window cannot see answers an error, and main
      // keeps its mark.
      if (ORCA_LAYOUT_OWNER_IS_MAIN && data.cancelsOpen && !takeRefusedTabOpen(explicitTargetId)) {
        window.api.ui.replyTabClose({ requestId: data.requestId, error: CLOSE_UNCONFIRMED_ERROR })
        return
      }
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
