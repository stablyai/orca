import { useCallback, useEffect, useLayoutEffect, useRef } from 'react'
import { TAB_DRAG_ACTIVATION_DISTANCE_PX } from '../../tab-group/drag/useTabDragSplit'
import { beginTabStripPointerGesture } from './tab-strip-pointer-gesture'
import { isAgentInputMovingFocus } from '../../browser-pane/host-guest/input/agent-input-focus-guard'
import { isRowActivationKey } from '@/lib/list-interaction/list-row-interaction'

/** Activate from release displacement, not asynchronously cleared drag state, so drags stay inactive and post-drag clicks still work. */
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

export function useTabStripActivation({
  onActivate,
  disabled = false
}: {
  onActivate: () => void
  disabled?: boolean
}): {
  retirePendingActivation: () => void
  onPointerDown: (
    event: React.PointerEvent,
    dragListener?: (event: React.PointerEvent<Element>) => void
  ) => void
  onKeyDown: (event: React.KeyboardEvent) => void
} {
  const onActivateRef = useRef(onActivate)
  useLayoutEffect(() => {
    onActivateRef.current = onActivate
  })
  const cleanupRef = useRef<(() => void) | null>(null)

  const retirePendingActivation = useCallback(() => cleanupRef.current?.(), [])

  // Retire window listeners on unmount so held presses cannot activate dead tabs.
  useEffect(() => () => cleanupRef.current?.(), [])

  const onPointerDown = useCallback(
    (event: React.PointerEvent, dragListener?: (event: React.PointerEvent<Element>) => void) => {
      if (disabled || event.button !== 0) {
        return
      }
      // Start dnd-kit immediately; defer only the tab activation decision.
      dragListener?.(event)

      cleanupRef.current?.()
      const startX = event.clientX
      const startY = event.clientY
      const releaseTabStripPointerGesture = beginTabStripPointerGesture()
      const focusGuard = createEmbedderWindowFocusGuard()

      const cleanup = (): void => {
        window.removeEventListener('pointerup', onPointerUp)
        window.removeEventListener('pointercancel', onPointerCancel)
        window.removeEventListener('contextmenu', onPointerCancel)
        window.removeEventListener('blur', onWindowBlur)
        window.removeEventListener('focus', onWindowFocus)
        releaseTabStripPointerGesture()
        cleanupRef.current = null
      }
      const onPointerUp = (upEvent: PointerEvent): void => {
        const wasDrag =
          Math.hypot(upEvent.clientX - startX, upEvent.clientY - startY) >=
          TAB_DRAG_ACTIVATION_DISTANCE_PX
        cleanup()
        // Use final release coordinates because packaged Chromium can deliver a stale first move after focus.
        if (!wasDrag) {
          onActivateRef.current()
        }
      }
      const onPointerCancel = (): void => {
        cleanup()
      }
      const onWindowBlur = (blurEvent: FocusEvent): void => {
        if (focusGuard.onWindowBlur(blurEvent)) {
          return
        }
        cleanup()
      }
      const onWindowFocus = (focusEvent: FocusEvent): void => {
        if (focusGuard.onWindowFocus(focusEvent)) {
          return
        }
        cleanup()
      }

      window.addEventListener('pointerup', onPointerUp)
      window.addEventListener('pointercancel', onPointerCancel)
      window.addEventListener('contextmenu', onPointerCancel)
      window.addEventListener('blur', onWindowBlur)
      window.addEventListener('focus', onWindowFocus)
      cleanupRef.current = cleanup
    },
    [disabled]
  )

  const onKeyDown = useCallback(
    (event: React.KeyboardEvent) => {
      if (disabled || !isRowActivationKey(event)) {
        return
      }
      event.preventDefault()
      onActivateRef.current()
    },
    [disabled]
  )

  return { onPointerDown, retirePendingActivation, onKeyDown }
}
