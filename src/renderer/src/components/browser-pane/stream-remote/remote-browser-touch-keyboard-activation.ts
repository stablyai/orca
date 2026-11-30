const TOUCH_TAP_SLOP_PX = 10
const MAX_TRACKED_TOUCH_POINTERS = 16

type TouchPointerEvent = {
  pointerId: number
  pointerType: string
  clientX: number
  clientY: number
  isPrimary?: boolean
}

type TouchTapCandidate = {
  pointerId: number
  clientX: number
  clientY: number
}

export function isTouchLikePointerType(pointerType: string): boolean {
  return pointerType === 'touch' || pointerType === 'pen'
}

function isWithinTapSlop(down: TouchTapCandidate, current: TouchPointerEvent): boolean {
  return (
    Math.hypot(current.clientX - down.clientX, current.clientY - down.clientY) <= TOUCH_TAP_SLOP_PX
  )
}

export type RemoteBrowserTouchTapTracker = {
  onPointerDown: (event: TouchPointerEvent, button: 'left' | 'middle' | 'right') => void
  onPointerMove: (event: TouchPointerEvent) => void
  onPointerLeave: (event: TouchPointerEvent) => void
  /** Updates tap tracking for move/leave/cancel; returns true when the event is a cancel that should not forward hover. */
  handleMoveEvent: (event: TouchPointerEvent & { type: string }) => boolean
  onPointerUp: (event: TouchPointerEvent) => boolean
  reset: () => void
}

/** Tracks single-finger touch taps so drags, pans, and multi-touch do not pop up the soft keyboard. */
export function createRemoteBrowserTouchTapTracker(): RemoteBrowserTouchTapTracker {
  const activePointers = new Set<number>()
  let candidate: TouchTapCandidate | null = null

  const reset = (): void => {
    activePointers.clear()
    candidate = null
  }

  const onPointerMove = (event: TouchPointerEvent): void => {
    if (!candidate || candidate.pointerId !== event.pointerId) {
      return
    }
    if (!isWithinTapSlop(candidate, event)) {
      candidate = null
    }
  }

  const onPointerLeave = (event: TouchPointerEvent): void => {
    if (!isTouchLikePointerType(event.pointerType)) {
      return
    }
    activePointers.delete(event.pointerId)
    if (candidate?.pointerId === event.pointerId) {
      candidate = null
    }
  }

  return {
    onPointerDown(event, button) {
      if (!isTouchLikePointerType(event.pointerType)) {
        return
      }
      if (event.isPrimary === true || activePointers.size >= MAX_TRACKED_TOUCH_POINTERS) {
        activePointers.clear()
      }
      activePointers.add(event.pointerId)
      candidate =
        activePointers.size === 1 && button === 'left'
          ? { pointerId: event.pointerId, clientX: event.clientX, clientY: event.clientY }
          : null
    },
    onPointerMove,
    onPointerLeave,
    handleMoveEvent(event) {
      if (event.type === 'pointerleave' || event.type === 'pointercancel') {
        onPointerLeave(event)
        return event.type === 'pointercancel'
      }
      onPointerMove(event)
      return false
    },
    onPointerUp(event) {
      if (!isTouchLikePointerType(event.pointerType)) {
        return false
      }
      activePointers.delete(event.pointerId)
      const isTap =
        candidate !== null &&
        candidate.pointerId === event.pointerId &&
        isWithinTapSlop(candidate, event)
      if (candidate?.pointerId === event.pointerId) {
        candidate = null
      }
      return isTap
    },
    reset
  }
}

/**
 * Commits any active composition on press. Mouse pointers focus immediately; touch/pen pointers
 * wait for pointerup, which carries the transient user activation needed to open the soft keyboard.
 */
export function focusRemoteBrowserOnPointerDown(
  pointerType: string,
  keyboardProxy: HTMLTextAreaElement | null,
  fallback: HTMLElement
): void {
  if (keyboardProxy && 'composing' in keyboardProxy.dataset) {
    keyboardProxy.blur()
  }
  if (isTouchLikePointerType(pointerType)) {
    return
  }
  if (document.activeElement !== keyboardProxy) {
    ;(keyboardProxy ?? fallback).focus({ preventScroll: true })
  }
}

/**
 * Focuses the proxy under touch pointerup user activation. Blurs first when already active so
 * Android Chrome reopens a dismissed soft keyboard instead of treating focus() as a no-op.
 */
export function activateRemoteBrowserTouchKeyboard(
  keyboardProxy: HTMLTextAreaElement | null,
  fallback: HTMLElement | null
): void {
  const focusTarget = keyboardProxy ?? fallback
  if (!focusTarget) {
    return
  }
  if (document.activeElement === focusTarget) {
    focusTarget.blur()
  }
  focusTarget.focus({ preventScroll: true })
}
