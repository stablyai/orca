import { captureOffscreenPage } from '../backends/offscreen-page-viewport-capture-gate'
import type { BrowserCleanPageCapture } from '../../../shared/browser/element-grab/browser-grab-clean-capture'
import {
  isNativeCaptureBusy,
  occupyNativeCaptureLane,
  whenNativeCaptureLaneFree
} from '../../window/visibility/native-capture-lane'

type ReadbackImage = {
  isEmpty: () => boolean
  toDataURL: () => string
  getSize: () => { width: number; height: number }
}
type CapturableGuest<Image> = {
  isDestroyed: () => boolean
  capturePage: () => Promise<Image>
  once?: (event: 'destroyed', listener: () => void) => unknown
  off?: (event: 'destroyed', listener: () => void) => unknown
}
type ReadbackGuest = CapturableGuest<ReadbackImage>

/** Matches the renderer's former capture deadline, so a lost native completion cannot hold Draw. */
export const CLEAN_CAPTURE_DEADLINE_MS = 10_000

function once(run: () => void): () => void {
  let done = false
  return () => {
    if (!done) {
      done = true
      run()
    }
  }
}

/**
 * Cancellation does not end the wait. The caller's admission stays held until Electron settles the
 * readback or the deadline abandons it, so no successor arm or capture starts while native work is
 * in flight. Draw waits (within its deadline) for a native capture already in flight on the guest's
 * capture lane. A cancelled capture's late bytes are dropped. The paint hold outlives the caller's
 * deadline until Electron settles the readback, so the guest stays drawable and the pending capture
 * can clear its Chromium wake lock (#73414).
 */
export async function captureCleanGuestPage(
  guest: ReadbackGuest,
  signal: AbortSignal,
  holdPaint: () => () => void,
  deadlineMs = CLEAN_CAPTURE_DEADLINE_MS,
  canSubmit: () => boolean = () => true
): Promise<BrowserCleanPageCapture | null> {
  if (signal.aborted || guest.isDestroyed()) {
    return null
  }
  let releasePaint: () => void
  try {
    // Taking the lease first cancels a pending re-throttle.
    releasePaint = holdPaint()
  } catch {
    return null
  }
  const image = await readbackThroughCaptureLane(guest, signal, releasePaint, deadlineMs, {
    canSubmit
  })
  try {
    if (!image || image.isEmpty() || signal.aborted || guest.isDestroyed()) {
      return null
    }
    return { dataUrl: image.toDataURL(), ...image.getSize() }
  } catch {
    return null
  }
}

/** Draw's readback of the document its clean ran on: a wait the page navigates away during ends. */
export function captureCleanDocumentPage(
  guest: ReadbackGuest,
  signal: AbortSignal,
  holdPaint: () => () => void,
  sameDocument: () => boolean
): Promise<BrowserCleanPageCapture | null> {
  return captureCleanGuestPage(guest, signal, holdPaint, CLEAN_CAPTURE_DEADLINE_MS, sameDocument)
}

/**
 * One native readback through the guest's capture lane, for every grab capture (Draw's page and a
 * selection's crop). The deadline covers both the wait for a capture already in flight and the
 * readback itself; a readback it abandons keeps the lane until Electron settles it. Takes ownership
 * of `releasePaint`: the lease is held until the readback settles or its guest is destroyed, so the
 * pending native capture stays drawable and can clear its wake lock. `canSubmit` is checked right
 * before submitting, so a wait the page navigated away during never reads back the next document.
 * `confirmAfterWait` runs when the readback had to wait for the lane: what the caller prepared
 * before waiting may be stale, so it is confirmed again before submitting.
 */
export async function readbackThroughCaptureLane<Image>(
  guest: CapturableGuest<Image>,
  signal: AbortSignal,
  releasePaint: () => void,
  deadlineMs: number,
  {
    canSubmit = () => true,
    confirmAfterWait
  }: {
    canSubmit?: () => boolean
    confirmAfterWait?: () => Promise<boolean>
  } = {}
): Promise<Image | null> {
  const release = once(releasePaint)
  // The deadline also withdraws a pending lane wait, so repeated timed-out readbacks leave no registrations.
  let stopWaiting: () => void = () => {}
  let deadlineTimer: ReturnType<typeof setTimeout> | undefined
  const deadline = new Promise<null>((resolve) => {
    deadlineTimer = setTimeout(() => {
      stopWaiting()
      resolve(null)
    }, deadlineMs)
  })
  // Checking the lane, submitting and recording the readback happen in one synchronous step, so two
  // waiters woken together cannot both submit; a waiter that finds the lane taken registers again.
  // Wrapped, because resolving with the readback promise itself would wait for it to settle.
  const submitted = await new Promise<{ physical: Promise<Image | null> } | null>((resolve) => {
    let waited = false
    const attempt = (): void => {
      if (isNativeCaptureBusy(guest)) {
        waited = true
        const cancel = whenNativeCaptureLaneFree(guest, attempt)
        stopWaiting = () => {
          cancel()
          resolve(null)
        }
        return
      }
      stopWaiting = () => {}
      if (signal.aborted || guest.isDestroyed() || !canSubmit()) {
        resolve(null)
        return
      }
      if (waited && confirmAfterWait) {
        // Confirm, then retry the synchronous step; a lane taken meanwhile means waiting again.
        waited = false
        let withdrawn = false
        stopWaiting = () => {
          withdrawn = true
          resolve(null)
        }
        void confirmAfterWait().then(
          (confirmed) => {
            if (withdrawn) {
              return
            }
            if (confirmed) {
              attempt()
            } else {
              resolve(null)
            }
          },
          () => resolve(null)
        )
        return
      }
      try {
        // A capture can wait on a viewport change; a selection cancelled meanwhile must not submit.
        const physical = captureOffscreenPage(guest, () =>
          signal.aborted || guest.isDestroyed() || !canSubmit()
            ? Promise.resolve(null)
            : guest.capturePage()
        ).catch(() => null)
        occupyNativeCaptureLane(guest, physical)
        resolve({ physical })
      } catch {
        resolve(null)
      }
    }
    attempt()
  })
  if (!submitted) {
    clearTimeout(deadlineTimer)
    release()
    return null
  }
  const { physical } = submitted
  // A pending native readback keeps the guest drawable until Electron settles it, so the capture
  // can finish instead of holding Chromium's display-sleep wake lock indefinitely (#73414).
  // Destruction is also definitive: Electron may leave the native promise pending, so release the
  // lease then rather than pinning the host renderer's throttling to a gone guest.
  if (guest.isDestroyed()) {
    release()
  } else {
    try {
      guest.once?.('destroyed', release)
    } catch {}
  }
  const settle = (): void => {
    try {
      guest.off?.('destroyed', release)
    } catch {}
    release()
  }
  void physical.then(settle, settle)
  const image = await Promise.race([physical, deadline])
  clearTimeout(deadlineTimer)
  return image
}
