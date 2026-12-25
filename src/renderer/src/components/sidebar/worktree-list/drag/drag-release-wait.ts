import { endWindowDrag, noteLateRelease } from '@/lib/workspace/ownership/window-drag-log'
import { matchesDragPointerEnd, type DragPointerSession } from './drag-pointer-match'

const RELEASE_WAIT_MS = 100

/**
 * macOS reads the buttons when a move is handled, so the last move before a release can have none.
 * Such a move reaches no other listener, and only without a release soon after was that one lost.
 * Install it before the drag's own listeners.
 */
export function waitForDragRelease<TSession extends DragPointerSession>(args: {
  getSession: () => TSession | null
  /** Stop whatever still moves the list or the preview on its own. */
  onWait: () => void
  onLost: () => void
}): { isWaiting: () => boolean; stop: () => void } {
  let wait: { session: TSession; since: number; timer: number } | null = null
  const isWaiting = (): boolean => wait !== null && wait.session === args.getSession()
  const end = (): void => {
    window.clearTimeout(wait?.timer)
    wait = null
  }
  const lose = (): void => {
    const lost = isWaiting()
    end()
    if (lost) {
      endWindowDrag('lost_release')
      args.onLost()
    }
  }
  const onMove = (event: PointerEvent): void => {
    const session = args.getSession()
    if (!session || !matchesDragPointerEnd(session, event)) {
      return
    }
    if (event.buttons !== 0) {
      end()
      return
    }
    event.stopImmediatePropagation()
    if (!isWaiting()) {
      end()
      wait = { session, since: event.timeStamp, timer: window.setTimeout(lose, RELEASE_WAIT_MS) }
      args.onWait()
    }
  }
  const onRelease = (event: PointerEvent): void => {
    if (wait && isWaiting() && matchesDragPointerEnd(wait.session, event)) {
      noteLateRelease(Math.round(event.timeStamp - wait.since))
    }
  }
  window.addEventListener('pointermove', onMove, true)
  // Without its button the browser also drops the capture, just before it sends that move.
  window.addEventListener('lostpointercapture', onMove, true)
  window.addEventListener('pointerup', onRelease, true)
  window.addEventListener('pointerdown', lose, true)
  return {
    isWaiting,
    stop: () => {
      end()
      window.removeEventListener('pointermove', onMove, true)
      window.removeEventListener('lostpointercapture', onMove, true)
      window.removeEventListener('pointerup', onRelease, true)
      window.removeEventListener('pointerdown', lose, true)
    }
  }
}
