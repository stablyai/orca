import { isAgentInputMovingFocus } from '../../browser-pane/host-guest/input/agent-input-focus-guard'

let activeTabStripPointerGestureCount = 0
let activeRevealTabStripPointerGestureCount = 0
const releaseListeners = new Set<() => void>()
const forgivenEmbedderWindowEvents = new WeakSet<Event>()

function isGuestHoldingKeyboard(
  doc: Document | undefined = typeof document !== 'undefined' ? document : undefined
): boolean {
  return doc?.activeElement?.tagName === 'WEBVIEW'
}

/** Forgive embedder blur/focus bounces caused by webview guests or agent input, while letting real app switches cancel. */
export function createEmbedderWindowFocusGuard(
  doc: Document | undefined = typeof document !== 'undefined' ? document : undefined,
  options?: { recoverGuestBlur?: boolean }
): {
  onWindowBlur: (event?: Event) => boolean
  onWindowFocus: (event?: Event) => boolean
} {
  // Forgive one focus restoration when a gesture starts in a guest-blurred embedder; that press is leaving the guest.
  let pendingGuestFocusHandoff = isGuestHoldingKeyboard(doc)
  // Pair an agent-caused blur with its focus, which can arrive after the guard settles.
  let agentBlurPending = false

  return {
    onWindowBlur(event?: Event): boolean {
      const forgivenByPeer = event !== undefined && forgivenEmbedderWindowEvents.has(event)
      if (isAgentInputMovingFocus()) {
        agentBlurPending = true
        if (event) {
          forgivenEmbedderWindowEvents.add(event)
        }
        return true
      }
      if (options?.recoverGuestBlur && isGuestHoldingKeyboard(doc)) {
        pendingGuestFocusHandoff = true
        if (event) {
          forgivenEmbedderWindowEvents.add(event)
        }
        const activeElement = doc?.activeElement
        if (activeElement && 'blur' in activeElement && typeof activeElement.blur === 'function') {
          try {
            activeElement.blur()
          } catch {
            // Why swallowed: a webview guest may already be destroyed when its blur arrives.
          }
        }
        return true
      }
      return forgivenByPeer
    },
    onWindowFocus(event?: Event): boolean {
      const forgivenByPeer = event !== undefined && forgivenEmbedderWindowEvents.has(event)
      if (agentBlurPending || isAgentInputMovingFocus()) {
        agentBlurPending = false
        if (event) {
          forgivenEmbedderWindowEvents.add(event)
        }
        return true
      }
      if (pendingGuestFocusHandoff) {
        pendingGuestFocusHandoff = false
        if (event) {
          forgivenEmbedderWindowEvents.add(event)
        }
        return true
      }
      return forgivenByPeer
    }
  }
}

export function onTabStripPointerGestureRelease(listener: () => void): () => void {
  releaseListeners.add(listener)
  return () => releaseListeners.delete(listener)
}

export function beginTabStripPointerGesture(revealFocusedSlotOnRelease = true): () => void {
  activeTabStripPointerGestureCount += 1
  if (revealFocusedSlotOnRelease) {
    activeRevealTabStripPointerGestureCount += 1
  }
  let released = false

  return () => {
    if (released) {
      return
    }
    released = true
    activeTabStripPointerGestureCount = Math.max(0, activeTabStripPointerGestureCount - 1)
    if (revealFocusedSlotOnRelease) {
      activeRevealTabStripPointerGestureCount = Math.max(
        0,
        activeRevealTabStripPointerGestureCount - 1
      )
    }
    if (activeTabStripPointerGestureCount === 0) {
      for (const listener of releaseListeners) {
        listener()
      }
    }
  }
}

export function holdTabStripPointerGestureUntilRelease(
  targetWindow: Window,
  pointerId: number,
  revealFocusedSlotOnRelease = true
): void {
  const releaseGesture = beginTabStripPointerGesture(revealFocusedSlotOnRelease)
  const cleanup = (): void => {
    targetWindow.removeEventListener('pointerup', finish)
    targetWindow.removeEventListener('pointercancel', finish)
    targetWindow.removeEventListener('blur', cleanup)
    releaseGesture()
  }
  const finish = (releasedEvent: PointerEvent): void => {
    if (releasedEvent.pointerId !== pointerId) {
      return
    }
    cleanup()
  }
  targetWindow.addEventListener('pointerup', finish)
  targetWindow.addEventListener('pointercancel', finish)
  targetWindow.addEventListener('blur', cleanup)
}

export function isTabStripPointerGestureActive(): boolean {
  return activeTabStripPointerGestureCount > 0
}

export function isTabStripPointerGestureRevealOnRelease(): boolean {
  return activeRevealTabStripPointerGestureCount > 0
}
