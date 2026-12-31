import { endWindowDrag } from '@/lib/workspace/ownership/window-drag-log'
import { addAppKeyListener, removeAppKeyListener } from '@/lib/keyboard/app-keyboard-router'
import {
  matchesDragPointerEnd,
  matchesDragPointerMove,
  trackIndependentPenContacts,
  type DragPointerSession
} from './drag-pointer-match'
import { waitForDragRelease } from './drag-release-wait'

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
    if (event.key !== 'Escape' || !args.getSession()) {
      return
    }
    event.preventDefault()
    event.stopPropagation()
    endWindowDrag('escape')
    args.onCancel()
  }
  const onBlur = (): void => {
    endWindowDrag('blur')
    args.onCancel()
  }

  const stopTrackingPenContacts = trackIndependentPenContacts(args.getSession)
  window.addEventListener('pointermove', onPointerMove)
  window.addEventListener('pointerup', onPointerEnd)
  window.addEventListener('pointercancel', onPointerEnd)
  addAppKeyListener('keydown', onKeyDown)
  window.addEventListener('blur', onBlur)
  return () => {
    release.stop()
    stopTrackingPenContacts()
    window.removeEventListener('pointermove', onPointerMove)
    window.removeEventListener('pointerup', onPointerEnd)
    window.removeEventListener('pointercancel', onPointerEnd)
    removeAppKeyListener('keydown', onKeyDown)
    window.removeEventListener('blur', onBlur)
  }
}
