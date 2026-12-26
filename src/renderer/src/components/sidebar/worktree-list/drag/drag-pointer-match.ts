import { endWindowDrag } from '@/lib/workspace/ownership/window-drag-log'

const PRIMARY_POINTER_BUTTON_MASK = 1

export type DragPointerSession = {
  pointerId: number
  pointerType: string
  aliasedPointerId: number | null
  ignoredPenPointerIds: Set<number>
}

/** Match pointermove for an active drag, adopting move-only WSLg/X11 mouse-to-pen handoffs. */
export function matchesDragPointerMove(
  session: DragPointerSession,
  event: Pick<PointerEvent, 'pointerId' | 'pointerType' | 'buttons'>
): boolean {
  if (event.pointerId === session.pointerId) {
    return true
  }
  if (session.aliasedPointerId !== null) {
    return event.pointerId === session.aliasedPointerId
  }
  if (
    session.pointerType === 'mouse' &&
    event.pointerType === 'pen' &&
    !session.ignoredPenPointerIds.has(event.pointerId) &&
    (event.buttons & PRIMARY_POINTER_BUTTON_MASK) !== 0
  ) {
    session.aliasedPointerId = event.pointerId
    return true
  }
  return false
}

export function matchesDragPointerEnd(
  session: DragPointerSession,
  event: Pick<PointerEvent, 'pointerId'>
): boolean {
  return (
    event.pointerId === session.pointerId ||
    (session.aliasedPointerId !== null && event.pointerId === session.aliasedPointerId)
  )
}

/** Track pen contacts that initiated independently so WSLg adoption only accepts move-only handoffs. */
export function trackIndependentPenContacts(
  getSession: () => DragPointerSession | null
): () => void {
  const onPointerDown = (event: PointerEvent): void => {
    const session = getSession()
    if (
      session?.pointerType === 'mouse' &&
      event.pointerType === 'pen' &&
      event.pointerId !== session.pointerId &&
      event.pointerId !== session.aliasedPointerId
    ) {
      session.ignoredPenPointerIds.add(event.pointerId)
    }
  }
  const onPointerEnd = (event: PointerEvent): void => {
    getSession()?.ignoredPenPointerIds.delete(event.pointerId)
  }
  window.addEventListener('pointerdown', onPointerDown, true)
  window.addEventListener('pointerup', onPointerEnd, true)
  window.addEventListener('pointercancel', onPointerEnd, true)
  return () => {
    window.removeEventListener('pointerdown', onPointerDown, true)
    window.removeEventListener('pointerup', onPointerEnd, true)
    window.removeEventListener('pointercancel', onPointerEnd, true)
  }
}

/** Losing capture while the pressed row is still there can mean the release was lost; if not, the next move shows the row again. */
export function watchLostDragCapture(
  getSession: () => (DragPointerSession & { handleEl: HTMLElement }) | null,
  onLost: () => void
): () => void {
  const onLostCapture = (event: PointerEvent): void => {
    const session = getSession()
    if (session?.handleEl === event.target && matchesDragPointerEnd(session, event)) {
      endWindowDrag('lost_capture')
      onLost()
    }
  }
  window.addEventListener('lostpointercapture', onLostCapture, true)
  return () => window.removeEventListener('lostpointercapture', onLostCapture, true)
}
