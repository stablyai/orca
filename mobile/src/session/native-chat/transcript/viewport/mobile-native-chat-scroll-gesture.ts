export type MobileNativeChatScrollEventTarget = {
  addEventListener: (
    type: string,
    listener: (event: Event) => void,
    options?: boolean | AddEventListenerOptions
  ) => void
  removeEventListener: (
    type: string,
    listener: (event: Event) => void,
    options?: boolean | AddEventListenerOptions
  ) => void
}

function touchCountOf(event: Event): number | null {
  if (!('touches' in event)) {
    return null
  }
  const { touches } = event
  return typeof touches === 'object' &&
    touches !== null &&
    'length' in touches &&
    typeof touches.length === 'number'
    ? touches.length
    : null
}

function pointerInfoOf(event: Event): { id: number; isTouch: boolean } {
  const id = 'pointerId' in event && typeof event.pointerId === 'number' ? event.pointerId : 0
  const isTouch = 'pointerType' in event && event.pointerType === 'touch'
  return { id, isTouch }
}

/** Tracks active pointer/touch contact on a scroller; touch `pointercancel` is a lift only when no touch contact remains. */
export function connectMobileNativeChatScrollContact(
  viewport: MobileNativeChatScrollEventTarget,
  onStart: () => void,
  onEnd: () => void,
  options?: { capture?: boolean; ownerDocument?: MobileNativeChatScrollEventTarget | null }
) {
  const endTarget: MobileNativeChatScrollEventTarget =
    options?.ownerDocument ??
    (typeof Element !== 'undefined' && viewport instanceof Element
      ? viewport.ownerDocument
      : viewport)
  const capture = options?.capture === true
  const listenOptions: AddEventListenerOptions = capture
    ? { capture: true, passive: true }
    : { passive: true }
  const pointers = new Set<number>()
  const touchPointers = new Set<number>()
  const touchTargets = new Set<EventTarget>()
  let contacts = 0
  const active = () => contacts > 0 || pointers.size > 0 || touchPointers.size > 0
  const releaseTargets = () => {
    for (const target of touchTargets) {
      target.removeEventListener('touchend', onTouchEnd, true)
      target.removeEventListener('touchcancel', onTouchEnd, true)
    }
    touchTargets.clear()
  }
  const endTouch = (pointerEnded = false) => {
    const wasTouching = pointerEnded || contacts > 0 || touchPointers.size > 0
    contacts = 0
    touchPointers.clear()
    releaseTargets()
    if (wasTouching && !active()) {
      onEnd()
    }
  }
  const onTouchEnd = (event: Event) => {
    const count = touchCountOf(event)
    if (count !== null && count > 0) {
      contacts = count
      return
    }
    endTouch()
  }
  const onTouchStart = (event: Event) => {
    contacts = Math.max(1, touchCountOf(event) ?? 1)
    onStart()
    const target = event.target
    if (target && !touchTargets.has(target)) {
      target.addEventListener('touchend', onTouchEnd, { capture: true, passive: true })
      target.addEventListener('touchcancel', onTouchEnd, { capture: true, passive: true })
      touchTargets.add(target)
    }
  }
  const onPointerStart = (event: Event) => {
    const { id, isTouch } = pointerInfoOf(event)
    ;(isTouch ? touchPointers : pointers).add(id)
    onStart()
  }
  const onPointerEnd = (event: Event) => {
    const { id, isTouch } = pointerInfoOf(event)
    if (isTouch) {
      if (!touchPointers.delete(id)) {
        return
      }
      // Native touch panning fires pointercancel while a touch contact is still active;
      // wait for lift in that case, but release immediately when no touch contacts remain.
      if (
        touchPointers.size === 0 &&
        (event.type === 'pointerup' ? contacts <= 1 : contacts === 0)
      ) {
        endTouch(true)
      }
    } else if (pointers.delete(id) && !active()) {
      onEnd()
    }
  }
  // A page hidden mid-press can lose the lift, which would hold growth until the next touch.
  const onVisibility = () => {
    if (active()) {
      pointers.clear()
      endTouch(true)
    }
  }
  viewport.addEventListener('pointerdown', onPointerStart, listenOptions)
  viewport.addEventListener('touchstart', onTouchStart, listenOptions)
  endTarget.addEventListener('pointerup', onPointerEnd, listenOptions)
  endTarget.addEventListener('pointercancel', onPointerEnd, listenOptions)
  endTarget.addEventListener('touchend', onTouchEnd, listenOptions)
  endTarget.addEventListener('touchcancel', onTouchEnd, listenOptions)
  endTarget.addEventListener('visibilitychange', onVisibility, listenOptions)
  return {
    active,
    dispose: () => {
      releaseTargets()
      pointers.clear()
      touchPointers.clear()
      contacts = 0
      viewport.removeEventListener('pointerdown', onPointerStart, listenOptions)
      viewport.removeEventListener('touchstart', onTouchStart, listenOptions)
      endTarget.removeEventListener('pointerup', onPointerEnd, listenOptions)
      endTarget.removeEventListener('pointercancel', onPointerEnd, listenOptions)
      endTarget.removeEventListener('touchend', onTouchEnd, listenOptions)
      endTarget.removeEventListener('touchcancel', onTouchEnd, listenOptions)
      endTarget.removeEventListener('visibilitychange', onVisibility, listenOptions)
    }
  }
}

export function connectMobileNativeChatScrollGesture(
  viewport: HTMLElement,
  onStart: () => void,
  onEnd: () => void
) {
  let inputSession = false
  let version = 0
  const start = () => {
    inputSession = true
    version += 1
    onStart()
  }
  const contact = connectMobileNativeChatScrollContact(viewport, start, onEnd, {
    ownerDocument: viewport.ownerDocument
  })
  const onMove = () => {
    if (contact.active()) {
      inputSession = true
      version += 1
    }
  }
  const onWheel = () => {
    start()
    onEnd()
  }
  const onKey = (event: KeyboardEvent) => {
    const target = event.target
    const editable =
      target instanceof HTMLElement &&
      (target.isContentEditable || target.closest('input, textarea, [contenteditable="true"]'))
    if (
      event.key === 'Tab' ||
      (!editable &&
        ['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' '].includes(event.key))
    ) {
      start()
      onEnd()
    }
  }
  viewport.addEventListener('pointermove', onMove, { passive: true })
  viewport.addEventListener('touchmove', onMove, { passive: true })
  viewport.addEventListener('wheel', onWheel, { passive: true })
  viewport.addEventListener('keydown', onKey)
  return {
    active: contact.active,
    navigating: () => inputSession,
    version: () => version,
    settled: () => {
      if (!contact.active()) {
        inputSession = false
      }
    },
    dispose: () => {
      contact.dispose()
      viewport.removeEventListener('pointermove', onMove)
      viewport.removeEventListener('touchmove', onMove)
      viewport.removeEventListener('wheel', onWheel)
      viewport.removeEventListener('keydown', onKey)
    }
  }
}
