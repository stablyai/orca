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
  onActivate: () => void
  disabled?: boolean
}): {
  retirePendingActivation: () => void
  onPointerDown: (
    event: React.PointerEvent,
    dragListener?: (event: React.PointerEvent<Element>) => void
  ) => void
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

  return { onPointerDown, retirePendingActivation }
}

// Keep controls outside the tab and omit dnd-kit's button role and Space-to-drag instructions.
export function tabStripTabProps(
  isActive: boolean,
  onActivate: () => void,
  tabStop: boolean,
  editing = false
): React.HTMLAttributes<HTMLSpanElement> {
  return {
    role: 'tab',
    'aria-selected': isActive,
    tabIndex: tabStop && !editing ? 0 : -1,
    onKeyDown(event) {
      if (
        !editing &&
        !event.defaultPrevented &&
        !event.nativeEvent.isComposing &&
        isRowActivationKey(event)
      ) {
        event.preventDefault()
        onActivate()
      }
    },
    onClick(event) {
      // Assistive clicks have no preceding pointer gesture to activate the tab.
      if (!editing && event.detail === 0) {
        onActivate()
      }
    }
  }
}
