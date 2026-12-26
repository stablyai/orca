import type { WebContents } from 'electron'

type FramePointerInput = 'mouseDown' | 'mouseUp'

// Frame-session CDP input bypasses this widget's own input events, so the route reports it here.
const observers = new WeakMap<WebContents, (type: FramePointerInput) => void>()

export function noteGuestFramePointer(guest: WebContents, type: FramePointerInput): void {
  observers.get(guest)?.(type)
}

/** Credits the press or release a frame-session MouseEvent carries, which bypasses the opener's input events. */
export function noteFramePointerInput(
  guest: WebContents,
  method: string,
  params: Record<string, unknown>
): void {
  const pointerType =
    method === 'Input.dispatchMouseEvent' && typeof params.x === 'number' && params.x >= 0
      ? params.type === 'mousePressed'
        ? 'mouseDown'
        : params.type === 'mouseReleased'
          ? 'mouseUp'
          : null
      : null
  if (pointerType && typeof params.y === 'number' && params.y >= 0) {
    noteGuestFramePointer(guest, pointerType)
  }
}

export function onFramePointer(
  guest: WebContents,
  observer: (type: FramePointerInput) => void
): () => void {
  observers.set(guest, observer)
  return () => {
    if (observers.get(guest) === observer) {
      observers.delete(guest)
    }
  }
}
