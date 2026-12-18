import {
  focusTerminalTabSurface,
  reserveTerminalFocus,
  terminalSurfaceReady
} from '@/components/terminal-pane/input/focus/focus-terminal-tab-surface'
import { useAppStore } from '@/store/index'
import {
  activeTerminalId,
  trackMenuTerminalSelection
} from '@/components/terminal-pane/input/focus/terminal-menu-selection'

export { activeTerminalId }

const NEW_TAB_MENU_TERMINAL_FOCUS_RETRY_MS = 50
const NEW_TAB_MENU_TERMINAL_FOCUS_TIMEOUT_MS = 5000

export type MenuFocusAction = (options: {
  request: AbortController
  shouldFocus: () => boolean
}) => void
export type ReservedMenuFocus = { request: AbortController; focus: MenuFocusAction }

export function reserveMenuTerminalFocus(tabId?: string, worktreeId?: string): ReservedMenuFocus {
  const request = reserveTerminalFocus()
  const { signal } = request
  const selectedTab = trackMenuTerminalSelection(worktreeId, tabId, signal)
  const focus: MenuFocusAction = ({ shouldFocus }) => {
    if (!shouldFocus()) {
      request.abort()
      return
    }
    const expiresAt = Date.now() + NEW_TAB_MENU_TERMINAL_FOCUS_TIMEOUT_MS
    let retry: number | undefined
    const clearRetry = (): void => window.clearTimeout(retry)
    const cancel = (): void => request.abort()
    // A host snapshot can select the new tab before scrollback hydration mounts its pane.
    const focusWhenReady = (): void => {
      if (signal.aborted) {
        return
      }
      const target = selectedTab()
      if (target && target !== activeTerminalId(worktreeId)) {
        cancel()
      } else if (target && terminalSurfaceReady(target)) {
        document.removeEventListener('focusin', cancel, true)
        signal.removeEventListener('abort', clearRetry)
        const leaf = useAppStore.getState().terminalLayoutsByTabId[target]?.activeLeafId
        focusTerminalTabSurface(target, leaf, {
          request,
          shouldFocus: () => activeTerminalId(worktreeId) === target && shouldFocus()
        })
      } else if (Date.now() < expiresAt) {
        retry = window.setTimeout(focusWhenReady, NEW_TAB_MENU_TERMINAL_FOCUS_RETRY_MS)
      } else {
        cancel()
      }
    }
    document.addEventListener('focusin', cancel, { capture: true, signal })
    signal.addEventListener('abort', clearRetry, { once: true })
    focusWhenReady()
  }
  return { request, focus }
}
