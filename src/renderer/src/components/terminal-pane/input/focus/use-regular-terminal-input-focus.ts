import { useEffect } from 'react'
import {
  consumePageFocusLossForTerminalIme,
  getPaneOwnedActiveHelperTextarea,
  isXtermHelperTextarea,
  releaseTerminalFocusForOutsidePointerDown,
  releaseTerminalFocusForWindowBlur,
  resyncTerminalFocusForWindowFocus,
  syncFocusAfterFailedReclaim,
  trackPageFocusLossForTerminalIme
} from './regular-terminal-focus-ownership'
import { isFocusKeepingPress } from '@/lib/overlay-interaction/focus-keeping-press'
import {
  cancelPendingTerminalImeInputContextRefocusIn,
  isTerminalImeInputContextRefreshing,
  isTextEntryElement,
  refreshTerminalImeInputContext
} from '../ime/terminal-ime-input-context-refresh'
import { runSyncWithFinally } from '@/lib/run-with-finally'

export function useRegularTerminalInputFocus({
  containerRef
}: {
  containerRef: React.RefObject<HTMLDivElement | null>
}): void {
  useEffect(() => {
    const container = containerRef.current
    if (!container) {
      return
    }
    trackPageFocusLossForTerminalIme()
    let disposed = false
    let ownsRegularTerminalFocus = false
    let releasedHelperOnWindowBlur: HTMLElement | null = null
    let pendingReclaimHelper: HTMLElement | null = null
    let hasPendingExternalImeRefresh = false
    let windowFocusReclaimGeneration = 0
    let refreshingImeInputContext = false
    const syncFocused = (focused: boolean): void => {
      if (disposed) {
        return
      }
      ownsRegularTerminalFocus = focused
      if (focused) {
        windowFocusReclaimGeneration += 1
        releasedHelperOnWindowBlur = null
        pendingReclaimHelper = null
        hasPendingExternalImeRefresh = false
      }
      window.api.ui.setTerminalInputFocused?.(focused)
    }
    const onFocusIn = (event: FocusEvent): void => {
      if (!isXtermHelperTextarea(event.target)) {
        return
      }
      const target = event.target
      syncFocused(true)
      // Why: macOS keeps the input context of the field or browser page focus came from (#23864).
      const pageFocusWasLost = consumePageFocusLossForTerminalIme()
      if (
        pageFocusWasLost ||
        (isTextEntryElement(event.relatedTarget) && event.relatedTarget !== target)
      ) {
        refreshingImeInputContext = true
        runSyncWithFinally(
          () => {
            refreshTerminalImeInputContext(target, {
              onRefocusSkipped: (active) => syncFocusAfterFailedReclaim(active, syncFocused)
            })
          },
          () => {
            refreshingImeInputContext = false
          }
        )
      }
    }
    const onFocusOut = (event: FocusEvent): void => {
      if (!isXtermHelperTextarea(event.target)) {
        return
      }
      if (refreshingImeInputContext) {
        return
      }
      if (isXtermHelperTextarea(event.relatedTarget)) {
        if (!container.contains(event.relatedTarget)) {
          ownsRegularTerminalFocus = false
          hasPendingExternalImeRefresh = false
        }
        return
      }
      // Track external IME refreshes (e.g. focusTerminalTabSurface) so an outside click cancels them without keeping ownership latched true.
      if (isTerminalImeInputContextRefreshing(event.target)) {
        hasPendingExternalImeRefresh = true
      }
      syncFocused(false)
    }
    const onPointerDown = (event: PointerEvent): void => {
      // Per-pane O(1) gate: unfocused panes without pending blur/reclaim/IME work skip all DOM walks.
      if (
        !ownsRegularTerminalFocus &&
        releasedHelperOnWindowBlur === null &&
        pendingReclaimHelper === null &&
        !hasPendingExternalImeRefresh
      ) {
        return
      }
      if (
        (event.target instanceof Node && container.contains(event.target)) ||
        isFocusKeepingPress(event.target)
      ) {
        return
      }
      const activeElement = document.activeElement
      // An activating click outside the terminal supersedes any blur/focus reclaim or IME refocus.
      windowFocusReclaimGeneration += 1
      pendingReclaimHelper = null
      releasedHelperOnWindowBlur = null
      hasPendingExternalImeRefresh = false
      releaseTerminalFocusForOutsidePointerDown({
        container,
        activeElement,
        pointerTarget: event.target,
        syncFocused,
        outsideVerified: true
      })
      if (ownsRegularTerminalFocus && !isXtermHelperTextarea(document.activeElement)) {
        syncFocused(false)
      }
    }
    const onWindowBlur = (): void => {
      windowFocusReclaimGeneration += 1
      const interruptedReclaimHelper = pendingReclaimHelper
      pendingReclaimHelper = null
      hasPendingExternalImeRefresh = false
      const cancelledImeHelper = cancelPendingTerminalImeInputContextRefocusIn(container)
      releasedHelperOnWindowBlur =
        releaseTerminalFocusForWindowBlur({
          container,
          activeElement: document.activeElement,
          syncFocused
        }) ??
        cancelledImeHelper ??
        interruptedReclaimHelper
      if (ownsRegularTerminalFocus && !isXtermHelperTextarea(document.activeElement)) {
        syncFocused(false)
      }
    }
    const onWindowFocus = (): void => {
      const activeElement = document.activeElement
      const ownedActive = getPaneOwnedActiveHelperTextarea(container, activeElement)
      // Unfocused panes with nothing to reclaim exit in O(1); duplicate focus leaves an in-flight reclaim running.
      if (!ownedActive && releasedHelperOnWindowBlur === null) {
        return
      }
      const releasedHelper = releasedHelperOnWindowBlur
      releasedHelperOnWindowBlur = null
      windowFocusReclaimGeneration += 1
      const reclaimGeneration = windowFocusReclaimGeneration
      refreshingImeInputContext = true
      runSyncWithFinally(
        () =>
          resyncTerminalFocusForWindowFocus({
            container,
            activeElement,
            syncFocused,
            releasedHelper,
            isCancelled: () => windowFocusReclaimGeneration !== reclaimGeneration,
            onDeferredReclaimScheduled: (helper) => {
              pendingReclaimHelper = helper
            },
            onDeferredReclaimSettled: () => {
              if (windowFocusReclaimGeneration === reclaimGeneration) {
                pendingReclaimHelper = null
              }
            }
          }),
        () => {
          refreshingImeInputContext = false
        }
      )
    }
    if (
      isXtermHelperTextarea(document.activeElement) &&
      container.contains(document.activeElement)
    ) {
      syncFocused(true)
    }
    container.addEventListener('focusin', onFocusIn)
    container.addEventListener('focusout', onFocusOut)
    document.addEventListener('pointerdown', onPointerDown, true)
    window.addEventListener('blur', onWindowBlur)
    window.addEventListener('focus', onWindowFocus)
    return () => {
      windowFocusReclaimGeneration += 1
      pendingReclaimHelper = null
      hasPendingExternalImeRefresh = false
      cancelPendingTerminalImeInputContextRefocusIn(container)
      container.removeEventListener('focusin', onFocusIn)
      container.removeEventListener('focusout', onFocusOut)
      document.removeEventListener('pointerdown', onPointerDown, true)
      window.removeEventListener('blur', onWindowBlur)
      window.removeEventListener('focus', onWindowFocus)
      if (ownsRegularTerminalFocus && !isXtermHelperTextarea(document.activeElement)) {
        syncFocused(false)
      }
      disposed = true
    }
  }, [containerRef])
}
