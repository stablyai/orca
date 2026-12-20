// Press that cancelled a session; pointerId is null for a compat-mousedown canceller.
type CancellingGesture = {
  button: number
  pointerId: number | null
  sawRelease: boolean
  // First intervening same-button pointer; its compat follow-ups must not touch ownership.
  foreignPointerId: number | null
  foreignReleased: boolean
  foreignCompatPressed: boolean
  foreignCompatReleased: boolean
}
let cancellingGesture: CancellingGesture | null = null

export function setCancellingGesture(button: number, pointerId: number | null): void {
  cancellingGesture = {
    button,
    pointerId,
    sawRelease: false,
    foreignPointerId: null,
    foreignReleased: false,
    foreignCompatPressed: false,
    foreignCompatReleased: false
  }
}

export function clearCancellingGesture(): void {
  cancellingGesture = null
}

export function isCancellingGestureButton(button: number): boolean {
  return cancellingGesture?.button === button
}

// Consumes a follow-up of the cancelling press; click/auxclick ends the gesture, contextmenu does not (it precedes the release).
export function consumeCancellingEvent(event: MouseEvent, terminalFollowup: boolean): boolean {
  if (!cancellingGesture || event.button !== cancellingGesture.button) {
    return false
  }
  // Keyboard/programmatic activation is a detail-0 click with no pointer press; never consume or clear it.
  if (event.type === 'click' && event.detail === 0) {
    return false
  }
  const pointerId = 'pointerId' in event ? event.pointerId : null
  if (pointerId !== null) {
    if (pointerId === cancellingGesture.foreignPointerId) {
      if (event.type === 'pointerup') {
        cancellingGesture.foreignReleased = true
      }
      if (event.type === 'click' || event.type === 'auxclick') {
        // A PointerEvent click ends the foreign gesture; reset so a repeat tap is foreign again.
        cancellingGesture.foreignPointerId = null
        cancellingGesture.foreignReleased = false
        cancellingGesture.foreignCompatPressed = false
        cancellingGesture.foreignCompatReleased = false
      }
      return false
    }
    if (cancellingGesture.pointerId !== null && pointerId !== cancellingGesture.pointerId) {
      return false
    }
  } else if (
    event.type === 'mousedown' &&
    cancellingGesture.foreignPointerId !== null &&
    !cancellingGesture.foreignCompatPressed
  ) {
    // Claiming a pointerdown prevents the owner compat mousedown, and a mousedown claim consumes its own, so this first pointerId-less mousedown after a foreign press is the foreign one.
    cancellingGesture.foreignCompatPressed = true
    return false
  } else if (cancellingGesture.foreignReleased) {
    // The foreign pointer's compat mouseup/click carry no pointerId; pass them without touching ownership.
    if (event.type === 'mouseup' && !cancellingGesture.foreignCompatReleased) {
      cancellingGesture.foreignCompatReleased = true
      return false
    }
    if (
      (event.type === 'click' || event.type === 'auxclick') &&
      cancellingGesture.foreignCompatReleased
    ) {
      cancellingGesture.foreignPointerId = null
      cancellingGesture.foreignReleased = false
      cancellingGesture.foreignCompatPressed = false
      cancellingGesture.foreignCompatReleased = false
      return false
    }
  }
  if (event.type === 'pointerup' || event.type === 'mouseup') {
    // An owner release expires any pending foreign compat click (the foreign press may produce none).
    cancellingGesture.sawRelease = true
    cancellingGesture.foreignPointerId = null
    cancellingGesture.foreignReleased = false
    cancellingGesture.foreignCompatPressed = false
    cancellingGesture.foreignCompatReleased = false
  }
  if (terminalFollowup) {
    cancellingGesture = null
  }
  event.preventDefault()
  event.stopPropagation()
  event.stopImmediatePropagation()
  return true
}

// Only a same-pointer same-button press drops stale ownership; a pointerId-less canceller needs its release seen first.
export function releaseStaleCancellingGestureOnPointerPress(
  button: number,
  pointerId: number
): void {
  if (!cancellingGesture || cancellingGesture.button !== button) {
    return
  }
  if (
    cancellingGesture.pointerId === pointerId ||
    (cancellingGesture.pointerId === null && cancellingGesture.sawRelease)
  ) {
    cancellingGesture = null
    return
  }
  if (cancellingGesture.foreignPointerId === null) {
    cancellingGesture.foreignPointerId = pointerId
  }
}

// A mousedown after the cancelling release is a fresh press (e.g. chorded, with no new pointerdown), not a follow-up.
export function releaseStaleCancellingGestureOnMousePress(button: number): boolean {
  if (cancellingGesture?.button === button && cancellingGesture.sawRelease) {
    cancellingGesture = null
    return true
  }
  return false
}
