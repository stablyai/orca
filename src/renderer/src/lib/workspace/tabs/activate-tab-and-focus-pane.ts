import { useAppStore } from '@/store/index'
import { resolveActiveTabOwnerWorktreeId } from '@/store/terminals/ownership/active-tab-owner-worktree'
import { endSidebarListKeyboardNavigation } from '@/lib/text-input/focus/editable-focus-preservation'
import { FOCUS_TERMINAL_PANE_EVENT, type FocusTerminalPaneDetail } from '@/constants/terminal'
import { requestActivityTerminalLeafFocus } from '@/components/terminal-pane/input/focus/activity-terminal-focus-readiness'

let cancelPendingFocusPaneFrame: (() => void) | undefined

export function activateTabAndFocusPane(
  tabId: string,
  leafId: string | null,
  opts?: {
    ackPaneKeyOnSuccess?: string
    flashFocusedPane?: boolean
    scrollToBottomIfOutputSinceLastView?: boolean
    collapseExpandedPane?: boolean
    worktreeId?: string
    signal?: AbortSignal
  }
): void {
  const signal = opts?.signal
  if (signal?.aborted) {
    return
  }
  const { setActiveTab, setActiveTabType, tabsByWorktree, activeWorktreeId } =
    useAppStore.getState()
  // Reveal Terminal for tab-only activation, scoped to its owner so a late reveal cannot change another workspace’s surface.
  setActiveTabType(
    'terminal',
    resolveActiveTabOwnerWorktreeId(tabsByWorktree, activeWorktreeId, tabId) ?? activeWorktreeId
  )
  if (signal?.aborted) {
    return
  }
  setActiveTab(tabId)
  if (signal?.aborted) {
    return
  }
  cancelPendingFocusPaneFrame?.()
  if (signal && opts?.worktreeId) {
    if (leafId !== null) {
      endSidebarListKeyboardNavigation()
    }
    requestActivityTerminalLeafFocus({ ...opts, worktreeId: opts.worktreeId, tabId, leafId })
    return
  }
  if (leafId === null) {
    return
  }
  endSidebarListKeyboardNavigation()
  // Wait one frame for the new TerminalPane’s focus-event listener to mount.
  const clear = (): void => {
    if (cancelPendingFocusPaneFrame === cancel) {
      cancelPendingFocusPaneFrame = undefined
    }
    signal?.removeEventListener('abort', cancel)
  }
  const cancel = (): void => {
    cancelAnimationFrame(frame)
    clear()
  }
  const frame = requestAnimationFrame(() => {
    clear()
    if (signal?.aborted) {
      return
    }
    const detail: FocusTerminalPaneDetail = {
      tabId,
      leafId,
      ...(opts?.worktreeId ? { worktreeId: opts.worktreeId } : {}),
      ...(signal ? { signal } : {}),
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
  cancelPendingFocusPaneFrame = cancel
  signal?.addEventListener('abort', cancel, { once: true })
}
