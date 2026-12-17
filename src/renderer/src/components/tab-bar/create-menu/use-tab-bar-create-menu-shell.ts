import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { reserveTerminalFocus } from '@/components/terminal-pane/input/focus/focus-terminal-tab-surface'
import { getOverlayFocusOwners } from '@/lib/overlay-interaction/overlay-focus-ownership'
import {
  activeTerminalId,
  focusMenuTerminal,
  reserveMenuTerminalFocus,
  type MenuFocusAction,
  type ReservedMenuFocus
} from './new-tab-menu-terminal-focus'
import { useTabCreateMenuOpenBodyFlag } from './use-tab-create-menu-body-flag'

const NEW_TAB_MENU_TERMINAL_FOCUS_RETRY_MS = 50
const NEW_TAB_MENU_TERMINAL_FOCUS_TIMEOUT_MS = 5000

export type NewTabMenuFocus = MenuFocusAction | ReservedMenuFocus

type PendingFocus = { focus: MenuFocusAction; synchronous?: true }

export type TabBarCreateMenuShell = {
  newTabMenuOpen: boolean
  setNewTabMenuOpen: (open: boolean) => void
  handleNewTabMenuCloseAutoFocus: (event: Event, dismissedByEscape: boolean) => void
  clearPendingNewTabMenuFocusOnUnmount: (node: HTMLDivElement | null) => void
  queueNewActiveTerminalFocusAfterNewTabMenuClose: () => void
  queueTerminalTabFocusAfterNewTabMenuClose: (tabId: string) => void
  queueFocusAfterNewTabMenuClose: (focus: NewTabMenuFocus, synchronous?: true) => void
}

/** Lightweight open/focus shell owned by TabBar; picker/row hooks mount only while the menu is open. */
export function useTabBarCreateMenuShell(worktreeId?: string): TabBarCreateMenuShell {
  // Why: <webview> clicks are out-of-process, so Radix's document-pointerdown outside-click check misses them; use window blur.
  const [newTabMenuOpen, setNewTabMenuOpen] = useState(false)
  useTabCreateMenuOpenBodyFlag(newTabMenuOpen)

  const pendingFocusRef = useRef<PendingFocus | null>(null)
  const activeRequest = useRef<AbortController | null>(null)

  const cancelFocus = useCallback(() => {
    pendingFocusRef.current = null
    activeRequest.current?.abort()
    activeRequest.current = null
  }, [])

  const queueFocusAfterNewTabMenuClose = useCallback(
    (focus: NewTabMenuFocus, synchronous?: true): void => {
      cancelFocus()
      if (typeof focus === 'function') {
        activeRequest.current = new AbortController()
        pendingFocusRef.current = { focus, synchronous }
      } else {
        activeRequest.current = focus.request
        pendingFocusRef.current = { focus: focus.focus, synchronous }
      }
    },
    [cancelFocus]
  )

  const queueNewActiveTerminalFocusAfterNewTabMenuClose = useCallback((): void => {
    const previousActiveTabId = activeTerminalId(worktreeId)
    queueFocusAfterNewTabMenuClose({
      request: reserveTerminalFocus(),
      focus: (options) => {
        const { signal } = options.request
        // Paired web/SSH tab creation waits for a new terminal in the host snapshot.
        const expiresAt = Date.now() + NEW_TAB_MENU_TERMINAL_FOCUS_TIMEOUT_MS
        let retry: number | undefined
        const clearRetry = (): void => window.clearTimeout(retry)
        const focusWhenReady = (): void => {
          if (signal.aborted) {
            return
          }
          const tabId = activeTerminalId(worktreeId)
          if (tabId && tabId !== previousActiveTabId) {
            document.removeEventListener('focusin', cancelFocus, true)
            signal.removeEventListener('abort', clearRetry)
            focusMenuTerminal(tabId, worktreeId, options)
          } else if (Date.now() < expiresAt) {
            retry = window.setTimeout(focusWhenReady, NEW_TAB_MENU_TERMINAL_FOCUS_RETRY_MS)
          } else {
            cancelFocus()
          }
        }
        // Watch for claims while waiting instead of scanning the entire document on every retry.
        if (!options.shouldFocus()) {
          return
        }
        document.addEventListener('focusin', cancelFocus, { capture: true, signal })
        signal.addEventListener('abort', clearRetry, { once: true })
        focusWhenReady()
      }
    })
  }, [cancelFocus, queueFocusAfterNewTabMenuClose, worktreeId])

  const queueTerminalTabFocusAfterNewTabMenuClose = useCallback(
    (tabId: string): void =>
      queueFocusAfterNewTabMenuClose(reserveMenuTerminalFocus(tabId, worktreeId)),
    [queueFocusAfterNewTabMenuClose, worktreeId]
  )

  const handleNewTabMenuCloseAutoFocus = useCallback(
    (event: Event, dismissedByEscape: boolean): void => {
      const canceled = event.defaultPrevented
      // Escape can restore the trigger. Creating a tab hands focus to its new surface.
      if (!dismissedByEscape) {
        event.preventDefault()
      }
      const pending = pendingFocusRef.current
      const request = activeRequest.current
      pendingFocusRef.current = null
      if (canceled || !pending || !request || request.signal.aborted) {
        cancelFocus()
        return
      }
      const { signal } = request
      const shouldFocus = (): boolean => {
        const active = document.activeElement
        return (
          !signal.aborted &&
          (!active?.isConnected ||
            active === document.body ||
            active === document.documentElement) &&
          getOverlayFocusOwners().length === 0
        )
      }
      if (pending.synchronous) {
        pending.focus({ request, shouldFocus })
        return
      }
      document.addEventListener('focusin', cancelFocus, { capture: true, signal })
      const cancelFrame = (): void => cancelAnimationFrame(frame)
      const frame = requestAnimationFrame(() => {
        signal.removeEventListener('abort', cancelFrame)
        if (!signal.aborted) {
          document.removeEventListener('focusin', cancelFocus, true)
          pending.focus({ request, shouldFocus })
        }
      })
      signal.addEventListener('abort', cancelFrame, { once: true })
    },
    [cancelFocus]
  )

  const clearPendingNewTabMenuFocusOnUnmount = useCallback(
    (node: HTMLDivElement | null): void => {
      if (node === null) {
        cancelFocus()
      }
    },
    [cancelFocus]
  )

  useEffect(() => {
    if (!newTabMenuOpen) {
      return
    }
    const dismiss = (): void => setNewTabMenuOpen(false)
    window.addEventListener('blur', dismiss)
    return () => window.removeEventListener('blur', dismiss)
  }, [newTabMenuOpen])

  return useMemo(
    () => ({
      newTabMenuOpen,
      setNewTabMenuOpen,
      handleNewTabMenuCloseAutoFocus,
      clearPendingNewTabMenuFocusOnUnmount,
      queueNewActiveTerminalFocusAfterNewTabMenuClose,
      queueTerminalTabFocusAfterNewTabMenuClose,
      queueFocusAfterNewTabMenuClose
    }),
    [
      clearPendingNewTabMenuFocusOnUnmount,
      newTabMenuOpen,
      queueFocusAfterNewTabMenuClose,
      queueNewActiveTerminalFocusAfterNewTabMenuClose,
      queueTerminalTabFocusAfterNewTabMenuClose,
      handleNewTabMenuCloseAutoFocus
    ]
  )
}
