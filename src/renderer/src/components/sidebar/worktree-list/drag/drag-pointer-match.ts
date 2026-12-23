import { endWindowDrag } from '@/lib/workspace/ownership/window-drag-log'
import { waitForDragRelease } from './drag-release-wait'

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
      onLost()
    }
  }
  window.addEventListener('lostpointercapture', onLostCapture, true)
  return () => window.removeEventListener('lostpointercapture', onLostCapture, true)
}

export function attachDragPointerWindowListeners<
  TSession extends DragPointerSession & { promoted: boolean }
>(args: {
  getSession: () => TSession | null
  onMove: (session: TSession, event: PointerEvent) => void
  onEnd: (commit: boolean, event: PointerEvent) => void
  onCancel: () => void
  /** Stop scrolling: the drag stands still until its release is here. */
  onWait?: () => void
}): () => void {
  const release = waitForDragRelease({
    getSession: args.getSession,
    onWait: () => args.onWait?.(),
    onLost: args.onCancel
  })
  const onPointerMove = (event: PointerEvent): void => {
    const session = args.getSession()
    if (!session || !matchesDragPointerMove(session, event)) {
      return
    }
    args.onMove(session, event)
  }
  const onPointerEnd = (event: PointerEvent): void => {
    const session = args.getSession()
    if (!session || !matchesDragPointerEnd(session, event)) {
      return
    }
    if (event.type !== 'pointerup') {
      endWindowDrag(event.type)
    } else if (session.promoted && release.isWaiting()) {
      // The last moves were held back, so the drop is still placed at the one before them.
      args.onMove(session, event)
    }
    args.onEnd(event.type === 'pointerup', event)
  }
  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.key === 'Escape') {
      endWindowDrag('escape')
      args.onCancel()
    }
  }
  const onBlur = (): void => {
    endWindowDrag('blur')
    args.onCancel()
  }

  const stopTrackingPenContacts = trackIndependentPenContacts(args.getSession)
  window.addEventListener('pointermove', onPointerMove)
  window.addEventListener('pointerup', onPointerEnd)
  window.addEventListener('pointercancel', onPointerEnd)
  window.addEventListener('keydown', onKeyDown)
  window.addEventListener('blur', onBlur)
  return () => {
    release.stop()
    stopTrackingPenContacts()
    window.removeEventListener('pointermove', onPointerMove)
    window.removeEventListener('pointerup', onPointerEnd)
    window.removeEventListener('pointercancel', onPointerEnd)
    window.removeEventListener('keydown', onKeyDown)
    window.removeEventListener('blur', onBlur)
  }
}
