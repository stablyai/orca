import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { focusTerminalTabSurface } from '@/components/terminal-pane/input/focus/focus-terminal-tab-surface'
import { getOverlayFocusOwners } from '@/lib/overlay-interaction/overlay-focus-ownership'
import { useAppStore } from '../../../store/index'
import { useTabCreateMenuOpenBodyFlag } from './use-tab-create-menu-body-flag'

const NEW_TAB_MENU_TERMINAL_FOCUS_RETRY_MS = 50
const NEW_TAB_MENU_TERMINAL_FOCUS_TIMEOUT_MS = 5000

export type NewTabMenuFocus = (options: { signal: AbortSignal; shouldFocus: () => boolean }) => void

type PendingFocus = { focus: NewTabMenuFocus; synchronous?: true }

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
export function useTabBarCreateMenuShell(): TabBarCreateMenuShell {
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
      pendingFocusRef.current = { focus, synchronous }
    },
    [cancelFocus]
  )

  const queueNewActiveTerminalFocusAfterNewTabMenuClose = useCallback((): void => {
    const previousActiveTabId = useAppStore.getState().activeTabId
    queueFocusAfterNewTabMenuClose((options) => {
      // Paired web/SSH tab creation waits for a new terminal in the host snapshot.
      const expiresAt = Date.now() + NEW_TAB_MENU_TERMINAL_FOCUS_TIMEOUT_MS
      let retry: number | undefined
      const clearRetry = (): void => window.clearTimeout(retry)
      const focusWhenReady = (): void => {
        if (options.signal.aborted) {
          return
        }
        const state = useAppStore.getState()
        if (
          (state.activeTabType === 'terminal' || state.activeTabType === 'simulator') &&
          state.activeTabId &&
          state.activeTabId !== previousActiveTabId
        ) {
          document.removeEventListener('focusin', cancelFocus, true)
          options.signal.removeEventListener('abort', clearRetry)
          focusTerminalTabSurface(state.activeTabId, undefined, options)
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
      document.addEventListener('focusin', cancelFocus, { capture: true, signal: options.signal })
      options.signal.addEventListener('abort', clearRetry, { once: true })
      focusWhenReady()
    })
  }, [cancelFocus, queueFocusAfterNewTabMenuClose])

  const queueTerminalTabFocusAfterNewTabMenuClose = useCallback(
    (tabId: string): void =>
      queueFocusAfterNewTabMenuClose((options) =>
        focusTerminalTabSurface(tabId, undefined, options)
      ),
    [queueFocusAfterNewTabMenuClose]
  )

  const handleNewTabMenuCloseAutoFocus = useCallback(
    (event: Event, dismissedByEscape: boolean): void => {
      const canceled = event.defaultPrevented
      // Escape can restore the trigger. Creating a tab hands focus to its new surface.
      if (!dismissedByEscape) {
        event.preventDefault()
      }
      const pending = pendingFocusRef.current
      cancelFocus()
      if (canceled || !pending) {
        return
      }
      const request = new AbortController()
      activeRequest.current = request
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
        pending.focus({ signal, shouldFocus })
        return
      }
      document.addEventListener('focusin', cancelFocus, { capture: true, signal })
      const cancelFrame = (): void => cancelAnimationFrame(frame)
      const frame = requestAnimationFrame(() => {
        signal.removeEventListener('abort', cancelFrame)
        if (!signal.aborted) {
          document.removeEventListener('focusin', cancelFocus, true)
          pending.focus({ signal, shouldFocus })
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
