import { useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import { EmptyPanelMenuFocus } from '@/components/floating-terminal/focus/empty-panel-menu-focus'
import {
  getOverlayFocusOwners,
  subscribeOverlayCloses
} from '@/lib/overlay-interaction/overlay-focus-ownership'
import {
  reserveMenuTerminalFocus,
  type MenuFocusAction,
  type ReservedMenuFocus
} from './new-tab-menu-terminal-focus'
import { useTabCreateMenuOpenBodyFlag } from './use-tab-create-menu-body-flag'

export type NewTabMenuFocus = MenuFocusAction | ReservedMenuFocus

type PendingFocus = { focus: MenuFocusAction; synchronous?: true }

export type TabBarCreateMenuShell = {
  newTabMenuOpen: boolean
  setNewTabMenuOpen: (open: boolean) => void
  handleNewTabMenuCloseAutoFocus: (event: Event, dismissedByEscape: boolean) => void
  runPendingNewTabMenuFocusAfterClose: () => void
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

  const transferToPanel = useContext(EmptyPanelMenuFocus)
  const panelRequest = useRef<AbortController | null>(null)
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

  const queueTerminalFocus = useCallback(
    (tabId?: string): void => {
      const focus = reserveMenuTerminalFocus(tabId, worktreeId)
      queueFocusAfterNewTabMenuClose(focus)
      if (transferToPanel) {
        transferToPanel(focus.request)
        panelRequest.current = focus.request
      }
    },
    [queueFocusAfterNewTabMenuClose, transferToPanel, worktreeId]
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

  const runPendingNewTabMenuFocusAfterClose = useCallback((): void => {
    const pending = pendingFocusRef.current
    const request = activeRequest.current
    pendingFocusRef.current = null
    if (!pending || !request || request.signal.aborted) {
      return
    }
    const { signal } = request
    const shouldFocus = (): boolean => !signal.aborted && getOverlayFocusOwners().length === 0
    // Why: the account dialog restores focus after its exit animation; that focusin would cancel the handoff.
    let scheduled = false
    const deliverAfterRestore = (): void => {
      if (scheduled) {
        return
      }
      scheduled = true
      stopWatching()
      window.clearTimeout(fallback)
      requestAnimationFrame(() => {
        if (!signal.aborted) {
          pending.focus({ request, shouldFocus })
        }
      })
    }
    const stopWatching = subscribeOverlayCloses(deliverAfterRestore)
    const fallback = window.setTimeout(deliverAfterRestore, 1000)
    signal.addEventListener(
      'abort',
      () => {
        stopWatching()
        window.clearTimeout(fallback)
      },
      { once: true }
    )
    if (!document.querySelector('[role="dialog"]')) {
      deliverAfterRestore()
    }
  }, [])

  const clearPendingNewTabMenuFocusOnUnmount = useCallback(
    (node: HTMLDivElement | null): void => {
      if (node === null && activeRequest.current !== panelRequest.current) {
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
      runPendingNewTabMenuFocusAfterClose,
      clearPendingNewTabMenuFocusOnUnmount,
      queueNewActiveTerminalFocusAfterNewTabMenuClose: queueTerminalFocus,
      queueTerminalTabFocusAfterNewTabMenuClose: queueTerminalFocus,
      queueFocusAfterNewTabMenuClose
    }),
    [
      clearPendingNewTabMenuFocusOnUnmount,
      newTabMenuOpen,
      queueFocusAfterNewTabMenuClose,
      queueTerminalFocus,
      handleNewTabMenuCloseAutoFocus,
      runPendingNewTabMenuFocusAfterClose
    ]
  )
}
