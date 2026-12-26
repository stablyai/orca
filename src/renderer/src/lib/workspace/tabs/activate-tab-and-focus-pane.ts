import { useAppStore } from '@/store/index'
import { resolveActiveTabOwnerWorktreeId } from '@/store/terminals/ownership/active-tab-owner-worktree'
import { endSidebarListKeyboardNavigation } from '@/lib/text-input/focus/editable-focus-preservation'
import { FOCUS_TERMINAL_PANE_EVENT, type FocusTerminalPaneDetail } from '@/constants/terminal'

let cancelPendingPaneFocus: (() => void) | null = null

function runAfterNextFrame(callback: () => void): () => void {
  // A covered or minimized window draws no frames.
  if (globalThis.document?.visibilityState === 'hidden') {
    const timer = setTimeout(callback)
    return () => clearTimeout(timer)
  }
  const frameId = requestAnimationFrame(callback)
  return () => cancelAnimationFrame(frameId)
}

export function activateTabAndFocusPane(
  tabId: string,
  leafId: string | null,
  opts?: {
    ackPaneKeyOnSuccess?: string
    flashFocusedPane?: boolean
    scrollToBottomIfOutputSinceLastView?: boolean
    collapseExpandedPane?: boolean
  }
): void {
  const { setActiveTab, setActiveTabType, tabsByWorktree, activeWorktreeId } =
    useAppStore.getState()
  // Reveal Terminal for tab-only activation, scoped to its owner so a late reveal cannot change another workspace’s surface.
  setActiveTabType(
    'terminal',
    resolveActiveTabOwnerWorktreeId(tabsByWorktree, activeWorktreeId, tabId) ?? activeWorktreeId
  )
  setActiveTab(tabId)
  cancelPendingPaneFocus?.()
  cancelPendingPaneFocus = null
  if (leafId === null) {
    return
  }
  endSidebarListKeyboardNavigation()
  // Wait one frame for the new TerminalPane’s focus-event listener to mount.
  cancelPendingPaneFocus = runAfterNextFrame(() => {
    cancelPendingPaneFocus = null
    const detail: FocusTerminalPaneDetail = {
      tabId,
      leafId,
      ...(opts?.ackPaneKeyOnSuccess ? { ackPaneKeyOnSuccess: opts.ackPaneKeyOnSuccess } : {}),
      ...(opts?.flashFocusedPane ? { flashFocusedPane: true } : {}),
      ...(opts?.scrollToBottomIfOutputSinceLastView
        ? { scrollToBottomIfOutputSinceLastView: true }
        : {}),
      ...(opts?.collapseExpandedPane ? { collapseExpandedPane: true } : {})
    }
    window.dispatchEvent(
      new CustomEvent<FocusTerminalPaneDetail>(FOCUS_TERMINAL_PANE_EVENT, {
        detail
      })
    )
  })
}
