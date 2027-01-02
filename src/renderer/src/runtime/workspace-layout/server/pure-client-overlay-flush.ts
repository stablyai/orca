const overlayFlushes = new Map<() => Promise<boolean>, (environmentId: string) => boolean>()
/** A slow server can take this long to move a tab, whose text the user may still be typing. */
const TAB_MOVE_WINDOW_MS = 15_000
let sendAtOnceUntil = 0

/** One paired server's unsent texts; false when they did not arrive. `sendsFor`: whether it sends a server's texts now. Returns how to stop. */
export function registerPureClientOverlayFlush(
  flush: () => Promise<boolean>,
  sendsFor: (environmentId: string) => boolean = () => false
): () => void {
  overlayFlushes.set(flush, sendsFor)
  return () => overlayFlushes.delete(flush)
}

/** False while a server's layout is not live here: a flush then succeeds without its texts. */
export function sendsPureClientOverlayOf(environmentId: string): boolean {
  return [...overlayFlushes.values()].some((sendsFor) => sendsFor(environmentId))
}

/** Sends every paired server's unsent texts now: a tab leaving this window takes main's copy along.
 *  False when one did not arrive; the next flush sends it again. */
export async function flushPureClientDesktopOverlays(): Promise<boolean> {
  sendAtOnceUntil = performance.now() + TAB_MOVE_WINDOW_MS
  const arrived = await Promise.all([...overlayFlushes.keys()].map((flush) => flush()))
  return !arrived.includes(false)
}

/** Texts typed soon after such a flush must not wait either. */
export function sendsPureClientOverlaysAtOnce(): boolean {
  return performance.now() < sendAtOnceUntil
}
