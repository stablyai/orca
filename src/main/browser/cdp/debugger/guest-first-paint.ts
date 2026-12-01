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
// Once a guest's current main document has painted, skip Runtime.evaluate until a new main-frame navigation.
const paintedDocumentByGuest = new WeakSet<WebContents>()
const watchedPaintResetGuests = new WeakSet<WebContents>()

function watchGuestPaintInvalidation(guest: WebContents): void {
  if (watchedPaintResetGuests.has(guest) || typeof guest.on !== 'function') {
    return
  }
  watchedPaintResetGuests.add(guest)
  const reset = (): void => {
    paintedDocumentByGuest.delete(guest)
  }
  guest.on('did-start-navigation', (_event, _url, isInPlace, isMainFrame) => {
    if (isMainFrame && !isInPlace) {
      reset()
    }
  })
  guest.on('render-process-gone', reset)
}

// Answers the document to gate, or null. A failed or timed-out probe means a busy page.
async function unpaintedDocument(send: GuestSessionCdpSender): Promise<number | null> {
  const response = await settleWithin(
    send('Runtime.evaluate', {
      expression: `[${PAINTED_EXPRESSION}, performance.timeOrigin]`,
      returnByValue: true
    }),
    null
  )
  const value = readRecord(response, 'result')?.value
  return Array.isArray(value) && value[0] === false && typeof value[1] === 'number'
    ? value[1]
    : null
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
  const documentTimeOrigin = await unpaintedDocument(send)
  if (documentTimeOrigin === null) {
    paintedDocumentByGuest.add(guest)
    return
  }
  if (gatedDocumentByGuest.get(guest) === documentTimeOrigin) {
    paintedDocumentByGuest.add(guest)
    return
  }
  gatedDocumentByGuest.set(guest, documentTimeOrigin)
  const release = holdPaint()
  try {
    // Input sent before the paint is presented is still dropped; blank documents never record one.
    await settleWithin(
      send('Runtime.evaluate', { expression: AWAIT_FIRST_PAINT_EXPRESSION, awaitPromise: true }),
      null
    )
    paintedDocumentByGuest.add(guest)
  } finally {
    release()
  }
}
