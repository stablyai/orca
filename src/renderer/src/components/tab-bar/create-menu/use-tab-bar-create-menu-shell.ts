import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { focusTerminalTabSurface } from '@/lib/pane-manager/pane-focus/focus-terminal-tab-surface'
import { ignoreAgentInputWindowBlur } from '@/components/ui/agent-input-overlay-dismissal'
import { isFocusInOverlayOwner } from '@/lib/overlay-interaction/overlay-focus-ownership'
import { useLatestHandler } from '@/lib/use-latest-handler'
import { useAppStore } from '../../../store/index'
import {
  isTabCreateMenuOpen,
  useTabCreateMenuOpenBodyFlag
} from '@/lib/workspace/tabs/use-tab-create-menu-body-flag'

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
export function useTabBarCreateMenuShell(): TabBarCreateMenuShell {
  // Why: <webview> clicks are out-of-process, so Radix's document-pointerdown outside-click check misses them; use window blur.
  const [newTabMenuOpen, setNewTabMenuOpen] = useState(false)
  useTabCreateMenuOpenBodyFlag(newTabMenuOpen)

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

  const deferToReopenedMenu = useLatestHandler((tabId: string, shouldFocus: () => boolean) => {
    if (!newTabMenuOpen || pendingNewTabMenuFocusRef.current) {
      return
    }
    // Escape restores the trigger and outside clicks can focus another control.
    queueFocusAfterNewTabMenuClose(() =>
      focusTerminalTabSurface(tabId, undefined, { onlyIfFocusUnclaimed: true, shouldFocus })
    )
  })

  const focusTabUnlessMenuReopened = useCallback(
    (tabId: string): void => {
      const { activeTabId, activeTabType } = useAppStore.getState()
      const shouldFocus = (): boolean => {
        const latest = useAppStore.getState()
        const reachedTab = latest.activeTabType === 'terminal' && latest.activeTabId === tabId
        const switchedTab =
          latest.activeTabType !== activeTabType || latest.activeTabId !== activeTabId
        // A remote host can activate the new tab a moment late.
        if (switchedTab && !reachedTab) {
          return false
        }
        if (!isTabCreateMenuOpen() && !isFocusInOverlayOwner()) {
          return true
        }
        deferToReopenedMenu(tabId, shouldFocus)
        return false
      }
      focusTerminalTabSurface(tabId, undefined, { shouldFocus })
    },
    [deferToReopenedMenu]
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
        focusTabUnlessMenuReopened(state.activeTabId)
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
  }, [focusTabUnlessMenuReopened, queueFocusAfterNewTabMenuClose])

  const queueTerminalTabFocusAfterNewTabMenuClose = useCallback(
    (tabId: string): void =>
      queueFocusAfterNewTabMenuClose(() => focusTabUnlessMenuReopened(tabId)),
    [focusTabUnlessMenuReopened, queueFocusAfterNewTabMenuClose]
  )

  const runPendingNewTabMenuFocusAfterClose = useCallback((): void => {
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
    const dismiss = (): void => ignoreAgentInputWindowBlur(setNewTabMenuOpen)(false)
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
