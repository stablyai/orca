import { useAppStore } from '@/store/index'
import { captureTerminalPaneNoticeRetirement } from '../../mounting/terminal-pane-notice-retirement'
import { CLOSE_TERMINAL_PANE_EVENT, type CloseTerminalPaneDetail } from '@/constants/terminal'
import { collapseParkedTerminalLeaf } from '../../parking/output-watchers/parked-terminal-leaf-collapse'
import {
  capturedPanesByTabId,
  isTerminalTabParked
} from '../../parking/output-watchers/terminal-parked-watcher-registry'
import type { TerminalTabCloseIntent } from '../../../terminal/tab-lifecycle/terminal-tab-close-intent'

/** Remove main-closed leaves idempotently so this notice and local exit handling can arrive in either order. */
export function applyClosedTerminalLeafNotice(
  tabId: string,
  leafId: string,
  lastPaneCloseReason: TerminalTabCloseIntent,
  expectedPtyId?: string | null
): void {
  const captured = capturedPanesByTabId.get(tabId)
  const pane = captured?.panes.find((candidate) => candidate.leafId === leafId)
  if (pane?.noticeLifetime) {
    const retireNotice = captureTerminalPaneNoticeRetirement({
      tabId,
      leafId,
      worktreeId: captured!.worktreeId,
      lifetime: pane.noticeLifetime
    })
    delete pane.noticeLifetime
    retireNotice()
  }
  if (isTerminalTabParked(tabId)) {
    // A parked pane has no mounted close handler to release its binding before the next close.
    if (collapseParkedTerminalLeaf(tabId, leafId) && expectedPtyId) {
      useAppStore.getState().clearTabPtyId(tabId, expectedPtyId, { preserveSharedPtyState: true })
    }
    return
  }
  const detail: CloseTerminalPaneDetail = { tabId, leafId, lastPaneCloseReason, expectedPtyId }
  window.dispatchEvent(new CustomEvent(CLOSE_TERMINAL_PANE_EVENT, { detail }))
}
