import { useEffect, useState, type RefObject } from 'react'

const TOUCH_TAP_SLOP_PX = 10
const MAX_TRACKED_TOUCH_POINTERS = 16

type TouchPointerIdentity = {
  pointerId: number
  pointerType: string
  isPrimary?: boolean
}

type TouchPointerEvent = TouchPointerIdentity & {
  clientX: number
  clientY: number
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
  onOutsidePointerDown: (event: TouchPointerIdentity) => void
  onPointerMove: (event: TouchPointerEvent) => void
  onPointerLeave: (event: TouchPointerIdentity) => void
  onPointerCancel: (event: TouchPointerIdentity) => void
  /** Updates tap tracking for move/leave/cancel; returns true when the event is a cancel that should not forward hover. */
  handleMoveEvent: (event: TouchPointerEvent & { type: string }) => boolean
  onPointerUp: (event: TouchPointerEvent) => boolean
  reset: () => void
}

/** Tracks single-finger touch taps so drags, pans, and multi-touch do not pop up the soft keyboard. */
export function createRemoteBrowserTouchTapTracker(): RemoteBrowserTouchTapTracker {
  const activePointers = new Map<number, string>()
  let candidate: TouchTapCandidate | null = null

  const reset = (): void => {
    activePointers.clear()
    candidate = null
  }

  const trackPointerDown = (event: TouchPointerIdentity): boolean => {
    if (!isTouchLikePointerType(event.pointerType)) {
      return false
    }
    if (activePointers.size >= MAX_TRACKED_TOUCH_POINTERS) {
      activePointers.clear()
    } else if (event.isPrimary === true) {
      // isPrimary is scoped per pointerType, so only clear stale entries of the same type.
      for (const [pointerId, pointerType] of activePointers) {
        if (pointerType === event.pointerType) {
          activePointers.delete(pointerId)
        }
      }
    }
    activePointers.set(event.pointerId, event.pointerType)
    return true
  }

  const onPointerMove = (event: TouchPointerEvent): void => {
    if (!candidate || candidate.pointerId !== event.pointerId) {
      return
    }
    if (!isWithinTapSlop(candidate, event)) {
      candidate = null
    }
  }

  const onPointerLeave = (event: TouchPointerIdentity): void => {
    if (!isTouchLikePointerType(event.pointerType)) {
      return
    }
    if (candidate?.pointerId === event.pointerId) {
      candidate = null
    }
  }

  const onPointerCancel = (event: TouchPointerIdentity): void => {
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
      if (!trackPointerDown(event)) {
        return
      }
      candidate =
        activePointers.size === 1 && button === 'left' && event.isPrimary !== false
          ? { pointerId: event.pointerId, clientX: event.clientX, clientY: event.clientY }
          : null
    },
    onOutsidePointerDown(event) {
      if (!trackPointerDown(event)) {
        return
      }
      candidate = null
    },
    onPointerMove,
    onPointerLeave,
    onPointerCancel,
    handleMoveEvent(event) {
      if (event.type === 'pointercancel') {
        onPointerCancel(event)
        return true
      }
      if (event.type === 'pointerleave') {
        onPointerLeave(event)
        return false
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

/** Tracks frame touch taps and suppresses tap activation while another contact is active in the viewport gutter. */
export function useRemoteBrowserTouchTapTracker(
  remoteViewportRef: RefObject<HTMLDivElement | null>,
  imageRef: RefObject<HTMLImageElement | null>
): RemoteBrowserTouchTapTracker {
  const [tracker] = useState(createRemoteBrowserTouchTapTracker)
  useEffect(() => {
    const viewport = remoteViewportRef.current
    if (!viewport) {
      return
    }
    const ownerWindow = viewport.ownerDocument.defaultView ?? window
    const onViewportPointerDown = (event: PointerEvent): void => {
      if (event.target !== imageRef.current) {
        tracker.onOutsidePointerDown(event)
      }
    }
    const onWindowPointerEnd = (event: PointerEvent): void => {
      if (event.type === 'pointercancel' || event.target !== imageRef.current) {
        tracker.onPointerCancel(event)
      }
    }
    const onWindowBlur = (): void => {
      tracker.reset()
    }
    viewport.addEventListener('pointerdown', onViewportPointerDown, {
      capture: true,
      passive: true
    })
    ownerWindow.addEventListener('pointerup', onWindowPointerEnd, {
      capture: true,
      passive: true
    })
    ownerWindow.addEventListener('pointercancel', onWindowPointerEnd, {
      capture: true,
      passive: true
    })
    ownerWindow.addEventListener('blur', onWindowBlur)
    return () => {
      viewport.removeEventListener('pointerdown', onViewportPointerDown, { capture: true })
      ownerWindow.removeEventListener('pointerup', onWindowPointerEnd, { capture: true })
      ownerWindow.removeEventListener('pointercancel', onWindowPointerEnd, { capture: true })
      ownerWindow.removeEventListener('blur', onWindowBlur)
      tracker.reset()
    }
  }, [imageRef, remoteViewportRef, tracker])
  return tracker
}
