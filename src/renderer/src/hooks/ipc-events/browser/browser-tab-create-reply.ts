import { afterPendingTab } from '@/runtime/workspace-layout/intents/layout-owner-pending-tabs'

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
