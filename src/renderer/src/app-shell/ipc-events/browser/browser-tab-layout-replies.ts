// Answer remote browser requests once main's layout reflects the change.

import { ownWorkspaceValues } from '@/lib/workspace/ownership/own-workspace-entries'
import {
  afterPendingTab,
  isTabClosePending
} from '@/runtime/workspace-layout/intents/layout-owner-pending-tabs'
import { appStoreActions } from '@/store/actions'
import type { AppState } from '@/store/types'
import { createNonSecureContextUuid as createBrowserUuid } from '../../../../../shared/identifiers/non-secure-context-uuid'

/** The code main answers when its layout refused the tab, as a paired desktop reads it. */
const REFUSED_CODE = 'browser_tab_not_found'

/**
 * Answers a browser create once main's layout holds the tab (or page) asked for, so the frame
 * main's reply names already shows it; a refused open answers an error and starts nothing.
 */
export function replyOnceInLayout(requestId: string, pendingId: string, browserPageId: string) {
  afterPendingTab(pendingId, (outcome) =>
    window.api.ui.replyTabCreate(
      outcome === null ? { requestId, error: REFUSED_CODE } : { requestId, browserPageId }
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
  return { browserPageId: requestedPageId ?? createBrowserUuid(), namedByPage: true }
}

/** The code a refused close answers, as a paired desktop reads it. */
const CLOSE_REFUSED_CODE = 'browser_tab_close_refused'

export function closeAndReply(
  state: Pick<AppState, 'unifiedTabsByWorktree'>,
  requestId: string,
  workspaceId: string,
  pageId?: string
): void {
  const reply = (closed: boolean): void => {
    window.api.ui.replyTabClose(closed ? { requestId } : { requestId, error: CLOSE_REFUSED_CODE })
  }
  if (pageId) {
    appStoreActions.closeBrowserPage(pageId)
    afterPendingTab(pageId, (outcome) => reply(outcome !== null))
    return
  }
  closeBrowserTabInLayout(state, workspaceId, reply)
}

export function closeBrowserTabInLayout(
  state: Pick<AppState, 'unifiedTabsByWorktree'>,
  workspaceId: string,
  reply: (closed: boolean) => void
): void {
  const tabBarId = ownWorkspaceValues(state.unifiedTabsByWorktree)
    .flat()
    .find((tab) => tab.contentType === 'browser' && tab.entityId === workspaceId)?.id
  const pendingId = tabBarId ?? workspaceId
  appStoreActions.closeBrowserTab(workspaceId)
  afterPendingTab(pendingId, (outcome) => {
    // A close queued behind an open starts when the open settles.
    if (isTabClosePending(pendingId)) {
      afterPendingTab(pendingId, (closed) => reply(closed !== null))
    } else {
      reply(outcome !== null)
    }
  })
}
