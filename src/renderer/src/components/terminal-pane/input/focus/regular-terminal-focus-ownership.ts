import { isFocusKeepingPress } from '@/lib/overlay-interaction/focus-keeping-press'
import {
  cancelAllPendingTerminalImeInputContextRefocus,
  cancelPendingTerminalImeInputContextRefocusIn,
  hasPendingTerminalImeInputContextRefocus,
  isDocumentBodyOrNull,
  isTerminalImeInputContextRefocusPending,
  refreshTerminalImeInputContext,
  scheduleNextFrame,
  type TerminalImeInputContextRefocusScheduler
} from '@/lib/text-input/ime/terminal-ime-input-context-refresh'

export type TerminalInputFocusSync = (focused: boolean) => void

export function isXtermHelperTextarea(target: EventTarget | null): target is HTMLElement {
  return target instanceof HTMLElement && target.classList.contains('xterm-helper-textarea')
}

let windowMoveReleaseTracked = false
let windowMoveCancelEpoch = 0

// Drag regions swallow the press, so main reports a window drag; blurring hands Cmd+= back to UI zoom.
export function trackWindowMoveTerminalFocusRelease(): void {
  if (windowMoveReleaseTracked || typeof window === 'undefined') {
    return
  }
  windowMoveReleaseTracked = true
  window.api?.ui?.onWindowWillMove?.(() => {
    windowMoveCancelEpoch += 1
    cancelAllPendingTerminalImeInputContextRefocus()
    const active = document.activeElement
    if (isXtermHelperTextarea(active)) {
      active.blur()
    }
  })
}

// Why: returning from a browser guest gives the helper no text-field relatedTarget, yet macOS keeps
// the guest's input context (#23864); a page focus loss marks the next helper arrival for a rebuild.
let pageFocusLostSinceHelperArrival = false
let pageFocusLossTracked = false

export function trackPageFocusLossForTerminalIme(): void {
  if (pageFocusLossTracked || typeof window === 'undefined') {
    return
  }
  pageFocusLossTracked = true
  window.addEventListener('blur', () => {
    pageFocusLostSinceHelperArrival = true
  })
}

export function consumePageFocusLossForTerminalIme(): boolean {
  const lost = pageFocusLostSinceHelperArrival
  pageFocusLostSinceHelperArrival = false
  return lost
}

export function getPaneOwnedActiveHelperTextarea(
  container: HTMLElement,
  activeElement: Element | null
): HTMLElement | null {
  if (!isXtermHelperTextarea(activeElement) || !container.contains(activeElement)) {
    return null
  }
  return activeElement
}

export function releaseTerminalFocusForOutsidePointerDown(args: {
  container: HTMLElement
  activeElement: Element | null
  pointerTarget: EventTarget | null
  syncFocused: TerminalInputFocusSync
  /** Skip redundant contains/closest walks when the caller already verified an outside non-focus-keeping press. */
  outsideVerified?: boolean
}): boolean {
  const activeHelper = getPaneOwnedActiveHelperTextarea(args.container, args.activeElement)
  const hasPendingIme = hasPendingTerminalImeInputContextRefocus()
  if (!activeHelper && !hasPendingIme) {
    return false
  }

  if (
    !args.outsideVerified &&
    ((isNode(args.pointerTarget) && args.container.contains(args.pointerTarget)) ||
      isFocusKeepingPress(args.pointerTarget))
  ) {
    return false
  }

  const cancelledImeHelper = hasPendingIme
    ? cancelPendingTerminalImeInputContextRefocusIn(args.container)
    : null
  if (!activeHelper) {
    return cancelledImeHelper !== null
  }

  args.syncFocused(false)
  activeHelper.blur()
  return true
}

export function releaseTerminalFocusForWindowBlur(args: {
  container: HTMLElement
  activeElement: Element | null
  syncFocused: TerminalInputFocusSync
}): HTMLElement | null {
  // Return the exact owning helper; sibling splits share a container, so first-match lookup targets the wrong pane.
  const releasedHelper = getPaneOwnedActiveHelperTextarea(args.container, args.activeElement)
  if (!releasedHelper) {
    return null
  }

  args.syncFocused(false)
  return releasedHelper
}

export function resyncTerminalFocusForWindowFocus(args: {
  container: HTMLElement
  activeElement: Element | null
  syncFocused: TerminalInputFocusSync
  /** Reclaim the exact helper released on blur only if reactivation leaves body/null focused. */
  releasedHelper?: HTMLElement | null
  /** Abort a deferred reclaim when an outside click or later blur superseded this activation. */
  isCancelled?: () => boolean
  /** Notified when a deferred next-frame reclaim is scheduled vs when its frame settles. */
  onDeferredReclaimScheduled?: (helper: HTMLElement) => void
  onDeferredReclaimSettled?: () => void
  /** Override the macOS check (tests). Defaults to the navigator user agent. */
  isMac?: boolean
  /** Override the refocus scheduler (tests). Defaults to requestAnimationFrame. */
  scheduleRefocus?: TerminalImeInputContextRefocusScheduler
}): boolean {
  const ownedActive = getPaneOwnedActiveHelperTextarea(args.container, args.activeElement)
  let helper = ownedActive
  let needsProgrammaticFocus = false

  if (!helper) {
    const ownerDocument = args.container.ownerDocument
    const releasedHelper = args.releasedHelper
    if (
      releasedHelper &&
      releasedHelper.isConnected &&
      args.container.contains(releasedHelper) &&
      isDocumentBodyOrNull(args.activeElement, ownerDocument)
    ) {
      helper = releasedHelper
      needsProgrammaticFocus = true
    } else {
      return false
    }
  }

  const reclaimedHelper = helper

  // Reclaim next frame only without a newer owner; macOS also blurs first to rebuild stale NSTextInputContext.
  if (needsProgrammaticFocus) {
    const moveEpoch = windowMoveCancelEpoch
    args.onDeferredReclaimScheduled?.(reclaimedHelper)
    const schedule = args.scheduleRefocus ?? scheduleNextFrame
    schedule(() => {
      args.onDeferredReclaimSettled?.()
      if (args.isCancelled?.()) {
        return
      }
      if (windowMoveCancelEpoch !== moveEpoch || !reclaimedHelper.isConnected) {
        syncFocusAfterFailedReclaim(reclaimedHelper.ownerDocument.activeElement, args.syncFocused)
        return
      }
      const active = reclaimedHelper.ownerDocument.activeElement
      if (
        active === reclaimedHelper ||
        (isDocumentBodyOrNull(active, reclaimedHelper.ownerDocument) &&
          !hasPendingTerminalImeInputContextRefocus())
      ) {
        reclaimedHelper.focus()
        // The reclaim's focusin may start an input-context refresh, which blurs until next frame.
        if (
          reclaimedHelper.ownerDocument.activeElement === reclaimedHelper ||
          isTerminalImeInputContextRefocusPending(reclaimedHelper)
        ) {
          args.syncFocused(true)
        } else {
          syncFocusAfterFailedReclaim(reclaimedHelper.ownerDocument.activeElement, args.syncFocused)
        }
        return
      }
      syncFocusAfterFailedReclaim(active, args.syncFocused)
    })
    return true
  }

  args.syncFocused(true)

  // Why: macOS app reactivation leaves a stale NSTextInputContext on the
  // still-focused helper (electron#32307/#34952); non-mac returns false inside.
  const refreshed = refreshTerminalImeInputContext(reclaimedHelper, {
    isMac: args.isMac,
    // If another control wins during refresh, update the terminal ownership mirror accordingly.
    onRefocusSkipped: (active) => syncFocusAfterFailedReclaim(active, args.syncFocused),
    scheduleRefocus: args.scheduleRefocus
  })
  if (refreshed) {
    // This refresh covers the page focus loss; its refocus must not start a second one.
    consumePageFocusLossForTerminalIme()
  }

  return true
}

export function syncFocusAfterFailedReclaim(
  activeElement: Element | null,
  syncFocused: TerminalInputFocusSync
): void {
  // Older deferred reclaim cannot overwrite a newer xterm focusin or another pane's in-flight IME refresh.
  if (!isXtermHelperTextarea(activeElement) && !hasPendingTerminalImeInputContextRefocus()) {
    syncFocused(false)
  }
}

function isNode(value: EventTarget | null): value is Node {
  return typeof Node !== 'undefined' && value instanceof Node
}
