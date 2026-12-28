import type { AppState } from '@/store/types'
import { useAppStore } from '@/store/index'
import { isUnifiedTabPinned } from '@/store/slices/tabs/closing/pinned-tab-close-guard'
import { closeTerminalTab } from './terminal-tab-actions'
import { resolveTerminalCloseTarget } from './terminal-close-target'
import { readTerminalUserInputAtForLeaf } from '@/components/terminal-pane/input/terminal-input-activity'

/** Whether a finished Setup tab may close itself: single-pane, untouched, unpinned, and not its workspace's last tab. */
export function canAutoCloseSetupTab(state: AppState, tabId: string): boolean {
  const target = resolveTerminalCloseTarget(state, tabId, undefined)
  if (!target) {
    return false
  }
  const root = state.terminalLayoutsByTabId?.[tabId]?.root
  if (root && root.type !== 'leaf') {
    return false
  }
  // The host checked too, but a key typed here since then has not reached it yet.
  if (root && readTerminalUserInputAtForLeaf(tabId, root.leafId) !== undefined) {
    return false
  }
  if (isUnifiedTabPinned(state, target.worktreeId, target.terminalTabId)) {
    return false
  }
  // Counts chats, editors and browsers too; Setup is one of them, so another must remain.
  return state.reconcileWorktreeTabModel(target.worktreeId).renderableTabCount >= 2
}

/** Closes a finished Setup tab without prompting, stealing the selection or filling Reopen Closed Tab. */
export function autoCloseSetupTab(
  state: AppState,
  tabId: string,
  callbacks: { onClosed: () => void; onCancel: () => void }
): void {
  if (!canAutoCloseSetupTab(state, tabId)) {
    callbacks.onCancel()
    return
  }
  closeTerminalTab(tabId, {
    reason: 'requested',
    rejectPinned: true,
    captureRecentlyClosed: false,
    preserveWorktreeSelection: true,
    ...callbacks
  })
}

/** Takes a host's close request, forwarding only the outcome callbacks. */
export function autoCloseRequestedSetupTab(
  tabId: string,
  { onClosed, onCancel }: { onClosed: () => void; onCancel: () => void }
): void {
  autoCloseSetupTab(useAppStore.getState(), tabId, { onClosed, onCancel })
}
