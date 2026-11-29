import type { WebContents } from 'electron'

// Electron's offscreen compositor (Linux, Windows) aborts main when a page capture is pending while the
// page's viewport changes: the frame it draws at the old size for the capture is never swapped, and the
// draw's acknowledgement then finds no swap to finish. So on offscreen pages a viewport change waits for
// pending captures, and a capture waits until the change has drawn a frame at the new size.

type GatedPage = { isOffscreen?: () => boolean; isDestroyed?: () => boolean }
type Gate = { captures: Set<Promise<unknown>>; viewportChange: Promise<void> | null }

// A page that stopped drawing leaves captures and frames pending; it cannot draw the crashing frame either.
const CAPTURE_SETTLE_LIMIT_MS = 1_000
const NEW_SIZE_FRAME_LIMIT_MS = 500
const FRAME_WAIT_WORLD_ID = 1_207
// The second frame starts only after the first, at the new size, was submitted.
const TWO_FRAMES_SCRIPT =
  'new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))'

const gates = new WeakMap<GatedPage, Gate>()

function gateFor(page: GatedPage): Gate | null {
  if (page.isDestroyed?.() === true || page.isOffscreen?.() !== true) {
    return null
  }
  let gate = gates.get(page)
  if (!gate) {
    gate = { captures: new Set(), viewportChange: null }
    gates.set(page, gate)
  }
  return gate
}

function settleWithin(pending: Promise<unknown>, ms: number): Promise<void> {
  const started = Date.now()
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      console.error(`[DIAG gate timeout] ${Date.now()} after ${Date.now() - started}ms limit ${ms}`)
      resolve()
    }, ms)
    void pending.then(
      () => {
        clearTimeout(timer)
        resolve()
      },
      () => {
        clearTimeout(timer)
        resolve()
      }
    )
  })
}

/** Runs a viewport change (device metrics, visible size) so no capture overlaps it on an offscreen page. */
export async function changeOffscreenPageViewport<T>(
  page: WebContents,
  change: () => Promise<T>
): Promise<T> {
  const gate = gateFor(page)
  if (!gate) {
    return change()
  }
  while (gate.viewportChange) {
    await gate.viewportChange
  }
  let finish = (): void => {}
  gate.viewportChange = new Promise((resolve) => {
    finish = resolve
  })
  try {
    await settleWithin(Promise.allSettled(gate.captures), CAPTURE_SETTLE_LIMIT_MS)
    const result = await change()
    if (!page.isDestroyed()) {
      await settleWithin(
        page.executeJavaScriptInIsolatedWorld(FRAME_WAIT_WORLD_ID, [{ code: TWO_FRAMES_SCRIPT }]),
        NEW_SIZE_FRAME_LIMIT_MS
      )
    }
    return result
  } finally {
    gate.viewportChange = null
    finish()
  }
}

/** Starts a page capture (capturePage, Page.captureScreenshot) once no viewport change is pending. */
export async function captureOffscreenPage<T>(
  page: GatedPage,
  capture: () => Promise<T>
): Promise<T> {
  const gate = gateFor(page)
  if (!gate) {
    return capture()
  }
  while (gate.viewportChange) {
    await gate.viewportChange
  }
  const pending = capture()
  gate.captures.add(pending)
  const forget = (): void => {
    gate.captures.delete(pending)
  }
  void pending.then(forget, forget)
  return pending
}
