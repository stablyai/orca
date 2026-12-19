import type { WebContents } from 'electron'

type FramePointerInput = 'mouseDown' | 'mouseUp'

// Frame-session CDP input bypasses this widget's own input events, so the route reports it here.
const observers = new WeakMap<WebContents, (type: FramePointerInput) => void>()

export function noteGuestFramePointer(guest: WebContents, type: FramePointerInput): void {
  observers.get(guest)?.(type)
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
