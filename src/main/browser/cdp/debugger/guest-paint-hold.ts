import type { WebContents } from 'electron'
import { acquireElectronDebugger } from './electron-debugger-lease'

/** Draws a hidden guest while a capture or agent input needs its frames; returns its release. */
export type CapturePaintHold = (purpose?: 'screenshot') => () => void

function retainUntilSettled<T>(acquire: () => () => void, run: () => Promise<T>): Promise<T> {
  let release: () => void
  try {
    release = acquire()
  } catch (error) {
    return Promise.reject(error)
  }
  const pending = new Promise<T>((resolve) => resolve(run()))
  void pending.then(release, release)
  return pending
}

/**
 * Holds paint until Chromium answers the capture, not just while the caller waits. A capture stays
 * pending until the guest draws, and while pending it can hold macOS display sleep off ("Capturing");
 * timeouts do not cancel it (#24946).
 */
export function holdPaintUntilSettled<T>(
  holdPaint: CapturePaintHold,
  capture: () => Promise<T>
): Promise<T> {
  return retainUntilSettled(holdPaint, capture)
}

/** Also keeps the debugger attached: a detach rejects the command while Chromium keeps the capture. */
export function holdPaintUntilCdpCaptureSettles<T>(
  webContents: WebContents,
  holdPaint: CapturePaintHold,
  capture: () => Promise<T>
): Promise<T> {
  return retainUntilSettled(
    () => acquireElectronDebugger(webContents).release,
    () => retainUntilSettled(holdPaint, capture)
  )
}

const pendingRepaints = new WeakSet<WebContents>()

export function tryInvalidateGuest(webContents: WebContents, holdPaint?: CapturePaintHold): void {
  if (!holdPaint) {
    try {
      webContents.invalidate()
    } catch {
      // Guest teardown can reject repaint requests; still try CDP.
    }
    return
  }
  // Hidden webviews can ignore invalidate(). Read one pixel without changing the clip or keeping the display awake.
  if (pendingRepaints.has(webContents)) {
    return
  }
  pendingRepaints.add(webContents)
  const done = (): boolean => pendingRepaints.delete(webContents)
  void holdPaintUntilSettled(holdPaint, () =>
    webContents.capturePage(
      { x: 0, y: 0, width: 1, height: 1 },
      { stayHidden: true, stayAwake: false }
    )
  ).then(done, done)
}
