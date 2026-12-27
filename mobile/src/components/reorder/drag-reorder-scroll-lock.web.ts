import type { RefObject } from 'react'
import type { HostInstance, ScrollViewInstance } from 'react-native'

function resolveScrollableElement(ref: RefObject<ScrollViewInstance | null>): HTMLElement | null {
  const target: unknown = ref.current
  if (target instanceof HTMLElement) {
    return target
  }
  if (
    target !== null &&
    typeof target === 'object' &&
    'getScrollableNode' in target &&
    typeof target.getScrollableNode === 'function'
  ) {
    const node: unknown = target.getScrollableNode()
    return node instanceof HTMLElement ? node : null
  }
  return null
}

// Clear inline overflowY to restore RN Web’s class-driven scrolling; touch-action alone would leave wheels/trackpads enabled.
export function setDragReorderScrollEnabled(
  ref: RefObject<ScrollViewInstance | null>,
  enabled: boolean
): void {
  const node = resolveScrollableElement(ref)
  if (node) {
    node.style.overflowY = enabled ? '' : 'hidden'
  }
}

// Rows use touch-action: pan-y so swipes scroll natively; prevent touchmove once long-press activates so the browser doesn't cancel the drag.
export function attachDragReorderTouchScrollLock(
  ref: RefObject<HostInstance | null>,
  isDragging: () => boolean
): () => void {
  const node: unknown = ref.current
  if (!(node instanceof HTMLElement)) {
    return () => {}
  }
  const onTouchMove = (event: TouchEvent) => {
    if (isDragging() && event.cancelable) {
      event.preventDefault()
    }
  }
  node.addEventListener('touchmove', onTouchMove, { passive: false })
  return () => {
    node.removeEventListener('touchmove', onTouchMove)
  }
}
