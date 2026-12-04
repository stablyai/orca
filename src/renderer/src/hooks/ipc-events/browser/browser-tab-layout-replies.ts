// A windowed server's answers to a paired desktop's browser create or close: each waits for main's layout, so the frame main's reply names shows it.

import { ownWorkspaceValues } from '@/lib/workspace/ownership/own-workspace-entries'
import { afterPendingTab } from '@/runtime/workspace-layout/intents/layout-owner-pending-tabs'
import { createNonSecureContextUuid as createBrowserUuid } from '../../../../../shared/identifiers/non-secure-context-uuid'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../../shared/workspace-layout/layout-owner-switch'
import { BROWSER_TAB_CREATE_UNCONFIRMED } from '../../../../../shared/browser/workspaces/browser-tab-create-request'
import type { Tab } from '../../../../../shared/workspace-layout/tab-groups/tab-types'

/** The code main answers when its layout refused the tab, as a paired desktop reads it. */
const REFUSED_CODE = 'browser_tab_not_found'

/**
 * Answers a browser create once main's layout holds the tab (or page) asked for, so the frame
 * main's reply names already shows it; a refused open answers an error and starts nothing. A
 * failed call to main, or a refusal saying main already holds the id, answers a distinct error:
 * main may still show a tab under it.
 */
export function replyOnceInLayout(requestId: string, pendingId: string, browserPageId: string) {
  if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
    window.api.ui.replyTabCreate({ requestId, browserPageId })
    return
  }
  afterPendingTab(pendingId, (outcome, unconfirmed) =>
    window.api.ui.replyTabCreate(
      unconfirmed
        ? { requestId, error: BROWSER_TAB_CREATE_UNCONFIRMED }
        : outcome === null
          ? { requestId, error: REFUSED_CODE }
          : { requestId, browserPageId }
    )
  )
}

/**
 * The page id a create opens under, and whether main names the tab by it. A paired desktop sends
 * the id it drew; any other caller's is minted here, so the answer can wait for that tab in main.
 */
export function browserCreatePageNaming(requestedPageId: string | undefined): {
  browserPageId: string | undefined
  namedByPage?: true
} {
  if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
    return { browserPageId: requestedPageId }
  }
  return { browserPageId: requestedPageId ?? createBrowserUuid(), namedByPage: true }
}

/** The code a refused close answers, as a paired desktop reads it. */
const CLOSE_REFUSED_CODE = 'browser_tab_close_refused'

/**
 * Closes the tab, or one page of it, and answers once main's layout dropped it, so the frame
 * main's reply names no longer shows it; a close main refused answers an error.
 */
export function closeAndReply(
  state: {
    unifiedTabsByWorktree: Record<string, readonly Pick<Tab, 'id' | 'contentType' | 'entityId'>[]>
    closeBrowserPage: (pageId: string) => void
    closeBrowserTab: (browserTabId: string) => void
  },
  requestId: string,
  workspaceId: string,
  pageId?: string
): void {
  if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
    if (pageId) {
      state.closeBrowserPage(pageId)
    } else {
      state.closeBrowserTab(workspaceId)
    }
    window.api.ui.replyTabClose({ requestId })
    return
  }
  const tabBarId = ownWorkspaceValues(state.unifiedTabsByWorktree)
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
