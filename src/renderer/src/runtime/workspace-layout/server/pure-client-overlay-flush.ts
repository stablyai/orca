const overlayFlushes = new Set<() => Promise<boolean>>()
/** A slow server can take this long to move a tab, whose text the user may still be typing. */
const TAB_MOVE_WINDOW_MS = 15_000
let sendAtOnceUntil = 0

/** One paired server's unsent texts; false when they did not arrive. Returns how to stop. */
export function registerPureClientOverlayFlush(flush: () => Promise<boolean>): () => void {
  overlayFlushes.add(flush)
  return () => overlayFlushes.delete(flush)
}

/** Sends every paired server's unsent texts now: a tab leaving this window takes main's copy along.
 *  False when one did not arrive; the next flush sends it again. */
export async function flushPureClientDesktopOverlays(): Promise<boolean> {
  sendAtOnceUntil = performance.now() + TAB_MOVE_WINDOW_MS
  const pending = [...overlayFlushes].map((flush) => flush())
  // A closed or unfrozen server can still have writes in this window's queue.
  const queued =
    typeof window !== 'undefined' && window.api?.session?.flushPureClientDesktopOverlay?.()
  if (queued) {
    pending.push(queued)
  }
  const arrived = await Promise.all(pending)
  return !arrived.includes(false)
}

/** Texts typed soon after such a flush must not wait either. */
export function sendsPureClientOverlaysAtOnce(): boolean {
  return performance.now() < sendAtOnceUntil
}
