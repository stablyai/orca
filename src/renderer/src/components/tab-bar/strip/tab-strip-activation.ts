import { useCallback, useEffect, useLayoutEffect, useRef } from 'react'
import { TAB_DRAG_ACTIVATION_DISTANCE_PX } from '../../tab-group/drag/useTabDragSplit'
import {
  beginTabStripPointerGesture,
  createEmbedderWindowFocusGuard
} from './tab-strip-pointer-gesture'
import { isRowActivationKey } from '@/lib/list-interaction/list-row-interaction'

/** Activate from release displacement, not asynchronously cleared drag state, so drags stay inactive and post-drag clicks still work. */

export function useTabStripActivation({
  onActivate,
  disabled = false
}: {
  onActivate: (by: 'press' | 'key') => void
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
        window.removeEventListener('keydown', onEscape, { capture: true })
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
          onActivateRef.current('press')
        }
      }
      const onPointerCancel = (): void => {
        cleanup()
      }
      // Escape cancels the drag sensor, so the release that follows must not activate the tab.
      const onEscape = (keyEvent: KeyboardEvent): void => {
        if (keyEvent.code === 'Escape') {
          cleanup()
        }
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
      window.addEventListener('keydown', onEscape, { capture: true })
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
      onActivateRef.current('key')
    },
    [disabled]
  )

  return { onPointerDown, retirePendingActivation, onKeyDown }
}
