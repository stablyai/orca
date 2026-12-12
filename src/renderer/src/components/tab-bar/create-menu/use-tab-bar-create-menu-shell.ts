import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { focusTerminalTabSurface } from '@/components/terminal-pane/input/focus/focus-terminal-tab-surface'
import { useAppStore } from '../../../store/index'
import { OPEN_WORKSPACE_NEW_TAB_MENU } from '@/lib/workspace/tabs/workspace-tab-commands'
import { useTabCreateMenuOpenBodyFlag } from './use-tab-create-menu-body-flag'

const NEW_TAB_MENU_TERMINAL_FOCUS_RETRY_MS = 50
const NEW_TAB_MENU_TERMINAL_FOCUS_TIMEOUT_MS = 5000

export type TabBarCreateMenuShell = {
  newTabMenuOpen: boolean
  setNewTabMenuOpen: (open: boolean) => void
  runPendingNewTabMenuFocusAfterClose: () => void
  clearPendingNewTabMenuFocusOnUnmount: (node: HTMLDivElement | null) => void
  queueNewActiveTerminalFocusAfterNewTabMenuClose: () => void
  queueTerminalTabFocusAfterNewTabMenuClose: (tabId: string) => void
  queueFocusAfterNewTabMenuClose: (focus: () => void, synchronous?: true) => void
}

/** Lightweight open/focus shell owned by TabBar; picker/row hooks mount only while the menu is open. */
export function useTabBarCreateMenuShell(
  worktreeId: string,
  groupId?: string
): TabBarCreateMenuShell {
  // Why: <webview> clicks are out-of-process, so Radix's document-pointerdown outside-click check misses them; use window blur.
  const [newTabMenuOpen, setNewTabMenuOpen] = useState(false)
  useTabCreateMenuOpenBodyFlag(newTabMenuOpen)

  const shortcutFocusOrigin = useRef<HTMLElement | null>(null)
  useEffect(() => {
    const handleOpen = (event: Event): void => {
      if (
        event.defaultPrevented ||
        !(event instanceof CustomEvent) ||
        event.detail !== worktreeId ||
        (groupId !== undefined &&
          groupId !== useAppStore.getState().activeGroupIdByWorktree[worktreeId])
      ) {
        return
      }
      event.preventDefault()
      if (!newTabMenuOpen) {
        const focused = document.activeElement
        shortcutFocusOrigin.current = focused instanceof HTMLElement ? focused : null
        setNewTabMenuOpen(true)
      }
    }
    window.addEventListener(OPEN_WORKSPACE_NEW_TAB_MENU, handleOpen)
    return () => window.removeEventListener(OPEN_WORKSPACE_NEW_TAB_MENU, handleOpen)
  }, [groupId, newTabMenuOpen, worktreeId])

  const pendingNewTabMenuFocusRef = useRef<{ focus: () => void; synchronous?: true } | null>(null)
  const pendingNewTabMenuFocusAnimationRef = useRef<number | null>(null)
  const pendingNewTabMenuFocusRetryRef = useRef<number | null>(null)

  const clearPendingNewTabMenuFocusAnimation = useCallback((): void => {
    if (pendingNewTabMenuFocusAnimationRef.current !== null) {
      cancelAnimationFrame(pendingNewTabMenuFocusAnimationRef.current)
      pendingNewTabMenuFocusAnimationRef.current = null
    }
  }, [])

  const clearPendingNewTabMenuFocusRetry = useCallback((): void => {
    if (pendingNewTabMenuFocusRetryRef.current !== null) {
      window.clearTimeout(pendingNewTabMenuFocusRetryRef.current)
      pendingNewTabMenuFocusRetryRef.current = null
    }
  }, [])

  const queueFocusAfterNewTabMenuClose = useCallback(
    (focus: () => void, synchronous?: true): void => {
      clearPendingNewTabMenuFocusAnimation()
      clearPendingNewTabMenuFocusRetry()
      pendingNewTabMenuFocusRef.current = { focus, synchronous }
    },
    [clearPendingNewTabMenuFocusAnimation, clearPendingNewTabMenuFocusRetry]
  )

  const queueNewActiveTerminalFocusAfterNewTabMenuClose = useCallback((): void => {
    const previousActiveTabId = useAppStore.getState().activeTabId
    const focusWhenReady = (expiresAt: number, now: number): void => {
      const state = useAppStore.getState()
      if (
        (state.activeTabType === 'terminal' || state.activeTabType === 'simulator') &&
        state.activeTabId &&
        state.activeTabId !== previousActiveTabId
      ) {
        focusTerminalTabSurface(state.activeTabId)
        return
      }
      if (now >= expiresAt) {
        return
      }
      pendingNewTabMenuFocusRetryRef.current = window.setTimeout(() => {
        pendingNewTabMenuFocusRetryRef.current = null
        focusWhenReady(expiresAt, Date.now())
      }, NEW_TAB_MENU_TERMINAL_FOCUS_RETRY_MS)
    }
    queueFocusAfterNewTabMenuClose(() => {
      // Why: paired web/SSH tab creation is async; await the host snapshot's new terminal instead of the pre-existing active tab.
      focusWhenReady(Date.now() + NEW_TAB_MENU_TERMINAL_FOCUS_TIMEOUT_MS, Date.now())
    })
  }, [queueFocusAfterNewTabMenuClose])

  const queueTerminalTabFocusAfterNewTabMenuClose = useCallback(
    (tabId: string): void => queueFocusAfterNewTabMenuClose(() => focusTerminalTabSurface(tabId)),
    [queueFocusAfterNewTabMenuClose]
  )

  const runPendingNewTabMenuFocusAfterClose = useCallback((): void => {
    const origin = shortcutFocusOrigin.current
    shortcutFocusOrigin.current = null
    const pendingFocus = pendingNewTabMenuFocusRef.current
    pendingNewTabMenuFocusRef.current = null
    clearPendingNewTabMenuFocusAnimation()
    clearPendingNewTabMenuFocusRetry()
    if (pendingFocus?.synchronous) {
      pendingFocus.focus()
    } else if (pendingFocus) {
      pendingNewTabMenuFocusAnimationRef.current = requestAnimationFrame(() => {
        pendingNewTabMenuFocusAnimationRef.current = null
        pendingFocus.focus()
      })
    } else if (
      document.activeElement === document.body &&
      origin?.checkVisibility({ visibilityProperty: true })
    ) {
      origin.focus({ preventScroll: true })
    }
  }, [clearPendingNewTabMenuFocusAnimation, clearPendingNewTabMenuFocusRetry])

  const clearPendingNewTabMenuFocusOnUnmount = useCallback(
    (node: HTMLDivElement | null): void => {
      if (node !== null) {
        return
      }
      // Why: cancel the delayed focus handoff via this root ref cleanup, avoiding an otherwise cleanup-only React Effect.
      pendingNewTabMenuFocusRef.current = null
      clearPendingNewTabMenuFocusAnimation()
      clearPendingNewTabMenuFocusRetry()
    },
    [clearPendingNewTabMenuFocusAnimation, clearPendingNewTabMenuFocusRetry]
  )

  useEffect(() => {
    if (!newTabMenuOpen) {
      return
    }
    const dismiss = (): void => {
      shortcutFocusOrigin.current = null
      setNewTabMenuOpen(false)
    }
    window.addEventListener('blur', dismiss)
    return () => window.removeEventListener('blur', dismiss)
  }, [newTabMenuOpen])

  return useMemo(
    () => ({
      newTabMenuOpen,
      setNewTabMenuOpen,
      runPendingNewTabMenuFocusAfterClose,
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
      runPendingNewTabMenuFocusAfterClose
    ]
  )
}
