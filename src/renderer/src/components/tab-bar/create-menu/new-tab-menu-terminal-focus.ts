import {
  focusTerminalTabSurface,
  reserveTerminalFocus,
  terminalSurfaceReady
} from '@/components/terminal-pane/input/focus/focus-terminal-tab-surface'
import { useAppStore } from '@/store/index'
import {
  activeTerminalId,
  isMenuTerminalSelection,
  trackMenuTerminalSelection
} from '@/components/terminal-pane/input/focus/terminal-menu-selection'
import {
  registerMenuTerminalCreate,
  waitForMenuTerminalSurface
} from '@/components/terminal-pane/input/focus/terminal-menu-handoff'

export { activeTerminalId }

export type MenuFocusAction = (options: {
  request: AbortController
  shouldFocus: () => boolean
}) => void
export type ReservedMenuFocus = { request: AbortController; focus: MenuFocusAction }

export function reserveMenuTerminalFocus(tabId?: string, worktreeId?: string): ReservedMenuFocus {
  const request = reserveTerminalFocus()
  const { signal } = request
  const cancel = (): void => request.abort()
  let canFocus: (() => boolean) | undefined
  let creating = false
  let stopCreate: (() => void) | undefined
  let selected: string | undefined
  let timeout: number | undefined
  let stopWaiting: (() => void) | undefined

  function deliver(): void {
    const target = selected
    const shouldFocus = canFocus
    if (signal.aborted || !target) {
      return
    }
    if (activeTerminalId(worktreeId) !== target) {
      cancel()
      return
    }
    if (creating || !shouldFocus || !terminalSurfaceReady(target)) {
      return
    }
    stopWaiting?.()
    document.removeEventListener('focusin', cancel, true)
    const leaf = useAppStore.getState().terminalLayoutsByTabId[target]?.activeLeafId
    focusTerminalTabSurface(target, leaf, {
      request,
      shouldFocus: () =>
        isMenuTerminalSelection(target) && activeTerminalId(worktreeId) === target && shouldFocus()
    })
  }

  const select = (id: string): void => {
    stopCreate?.()
    selected = id
    window.clearTimeout(timeout)
    stopWaiting = waitForMenuTerminalSurface(id, signal, deliver)
    deliver()
  }
  const stopSelection = trackMenuTerminalSelection(worktreeId, tabId, signal, select)
  if (!tabId) {
    stopCreate = registerMenuTerminalCreate(worktreeId, signal, () => {
      stopCreate?.()
      stopSelection()
      // Wait for this command’s mirrored ID instead of following an unrelated tab change.
      creating = true
      window.clearTimeout(timeout)
      return (created) => {
        if (signal.aborted || !creating) {
          return
        }
        creating = false
        if (!created || activeTerminalId(worktreeId) !== created) {
          cancel()
          return
        }
        trackMenuTerminalSelection(worktreeId, created, signal, select)
      }
    })
  }

  const focus: MenuFocusAction = ({ shouldFocus }) => {
    if (!shouldFocus()) {
      cancel()
      return
    }
    canFocus = shouldFocus
    document.addEventListener('focusin', cancel, { capture: true, signal })
    if (!selected && !creating) {
      // A refused or undispatched command has no receipt to settle its reservation.
      timeout = window.setTimeout(cancel, 5000)
      signal.addEventListener('abort', () => window.clearTimeout(timeout), { once: true })
    }
    deliver()
  }
  return { request, focus }
}
