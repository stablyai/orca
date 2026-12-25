import type { WebContents } from 'electron'
import type { CapturePaintHold } from './guest-paint-hold'
import { isEmbeddedGuest } from '../input/guest-direct-key-input'
import {
  readRecord,
  settleWithin,
  type GuestSessionCdpSender
} from '../input/guest-frame-input-sessions'

const PAINTED_EXPRESSION = "performance.getEntriesByType('paint').length > 0"
const AWAIT_FIRST_PAINT_EXPRESSION = `new Promise((resolve) => {
  let frames = 0
  const tick = () => (${PAINTED_EXPRESSION} || ++frames >= 6 ? resolve() : requestAnimationFrame(tick))
  requestAnimationFrame(tick)
})`

// A document that paints only its background never records a paint entry, so gate it once.
const gatedDocumentByGuest = new WeakMap<WebContents, number>()
// Once a guest's current main document has painted, skip Runtime.evaluate until a new main-frame commit.
const paintedDocumentByGuest = new WeakSet<WebContents>()
const paintEpochByGuest = new WeakMap<WebContents, number>()
const watchedPaintResetGuests = new WeakSet<WebContents>()

function readGuestPaintEpoch(guest: WebContents): number {
  return paintEpochByGuest.get(guest) ?? 0
}

function bumpGuestPaintEpoch(guest: WebContents): void {
  paintEpochByGuest.set(guest, readGuestPaintEpoch(guest) + 1)
  paintedDocumentByGuest.delete(guest)
}

function watchGuestPaintInvalidation(guest: WebContents): void {
  if (watchedPaintResetGuests.has(guest) || typeof guest.on !== 'function') {
    return
  }
  watchedPaintResetGuests.add(guest)
  const reset = (): void => {
    bumpGuestPaintEpoch(guest)
  }
  // Invalidate on main-frame commit (not start) so input to the outgoing page cannot mark the incoming one painted.
  guest.on('did-navigate', reset)
  guest.on('render-process-gone', reset)
}

type FirstPaintProbeResult = 'painted' | 'unknown' | number

// Answers the unpainted document's timeOrigin, 'painted' when confirmed, or 'unknown' on timeout/failure.
async function probeFirstPaint(send: GuestSessionCdpSender): Promise<FirstPaintProbeResult> {
  const response = await settleWithin(
    send('Runtime.evaluate', {
      expression: `[${PAINTED_EXPRESSION}, performance.timeOrigin]`,
      returnByValue: true
    }),
    null
  )
  const value = readRecord(response, 'result')?.value
  if (!Array.isArray(value)) {
    return 'unknown'
  }
  if (value[0] === true) {
    return 'painted'
  }
  return value[0] === false && typeof value[1] === 'number' ? value[1] : 'unknown'
}

/**
 * Lets a guest document paint before agent input reaches it. Chromium drops input to a document
 * that has not painted, and one that loaded while its pane was parked never paints on its own.
 * A painted document keeps taking input once parked again, so the hold ends at the first paint.
 */
export async function waitForGuestFirstPaint(
  guest: WebContents,
  send: GuestSessionCdpSender,
  holdPaint: CapturePaintHold
): Promise<void> {
  if (!isEmbeddedGuest(guest)) {
    return
  }
  if (paintedDocumentByGuest.has(guest)) {
    return
  }
  watchGuestPaintInvalidation(guest)
  const epoch = readGuestPaintEpoch(guest)
  const probe = await probeFirstPaint(send)
  if (probe === 'unknown') {
    return
  }
  if (probe === 'painted') {
    if (readGuestPaintEpoch(guest) === epoch) {
      paintedDocumentByGuest.add(guest)
    }
    return
  }
  if (gatedDocumentByGuest.get(guest) === probe) {
    if (readGuestPaintEpoch(guest) === epoch) {
      paintedDocumentByGuest.add(guest)
    }
    return
  }
  gatedDocumentByGuest.set(guest, probe)
  const release = holdPaint()
  try {
    // Input sent before the paint is presented is still dropped; blank documents never record one.
    const awaited = await settleWithin(
      send('Runtime.evaluate', { expression: AWAIT_FIRST_PAINT_EXPRESSION, awaitPromise: true }),
      null
    )
    if (awaited !== null && readGuestPaintEpoch(guest) === epoch) {
      paintedDocumentByGuest.add(guest)
    }
  } finally {
    release()
  }
}
