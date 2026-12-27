import { useCallback, useEffect, useLayoutEffect, useRef } from 'react'
import { TAB_DRAG_ACTIVATION_DISTANCE_PX } from '../../tab-group/drag/useTabDragSplit'
import {
  beginTabStripPointerGesture,
  createEmbedderWindowFocusGuard
} from './tab-strip-pointer-gesture'
import { isTabCloseClick } from '@/lib/overlay-interaction/focus-keeping-press'
import { isRowActivationKey } from '@/lib/list-interaction/list-row-interaction'

/** Activate from release displacement, not asynchronously cleared drag state, so drags stay inactive and post-drag clicks still work. */

const preventFocusMove = (event: Event): void => event.preventDefault()

export function useTabStripActivation({
  onActivate,
  onShiftClick,
  disabled = false
}: {
  onActivate: () => void
  /** Replaces activation for Shift+click; leave out when the tab can't be closed that way. */
  onShiftClick?: () => void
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
  const onShiftClickRef = useRef(onShiftClick)
  useLayoutEffect(() => {
    onActivateRef.current = onActivate
    onShiftClickRef.current = onShiftClick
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
      const isDragged = (moveEvent: PointerEvent): boolean =>
        Math.hypot(moveEvent.clientX - startX, moveEvent.clientY - startY) >=
        TAB_DRAG_ACTIVATION_DISTANCE_PX
      // A drag that comes back to its start must not close the tab.
      let leftClickRange = false
      const onPointerMove = (moveEvent: PointerEvent): void => {
        leftClickRange = leftClickRange || isDragged(moveEvent)
      }
      const startsClose = onShiftClickRef.current !== undefined && isTabCloseClick(event)
      if (startsClose) {
        // Closing another tab must not take focus from the pane in use.
        window.addEventListener('mousedown', preventFocusMove, { capture: true, once: true })
        window.addEventListener('pointermove', onPointerMove)
      }

      const cleanup = (): void => {
        window.removeEventListener('mousedown', preventFocusMove, { capture: true })
        window.removeEventListener('pointermove', onPointerMove)
        window.removeEventListener('pointerup', onPointerUp)
        window.removeEventListener('pointercancel', onPointerCancel)
        window.removeEventListener('contextmenu', onPointerCancel)
        window.removeEventListener('blur', onWindowBlur)
        window.removeEventListener('focus', onWindowFocus)
        releaseTabStripPointerGesture()
        cleanupRef.current = null
      }
      const onPointerUp = (upEvent: PointerEvent): void => {
        const wasDrag = leftClickRange || isDragged(upEvent)
        cleanup()
        // Use final release coordinates because packaged Chromium can deliver a stale first move after focus.
        if (wasDrag) {
          return
        }
        if (startsClose && isTabCloseClick(upEvent) && onShiftClickRef.current) {
          onShiftClickRef.current()
        } else {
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
