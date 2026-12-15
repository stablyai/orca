import type { WebContents } from 'electron'
import { rendererPublicationThrottle } from '../../window/visibility/renderer-publication-throttle'

// Electron's offscreen compositor (Linux, Windows) aborts main when a page capture is pending while the
// page's viewport changes: the frame it draws at the old size for the capture is never swapped, and the
// draw's acknowledgement then finds no swap to finish. So on offscreen pages a viewport change waits for
// pending captures, and a capture waits until the change has drawn a frame at the new size.

type GatedPage = { isOffscreen?: () => boolean; isDestroyed?: () => boolean }
type Gate = { captures: Set<Promise<unknown>>; viewportChange: Promise<void> | null }

// A page that stopped drawing leaves captures and frames pending; it cannot draw the crashing frame either.
const CAPTURE_SETTLE_LIMIT_MS = 1_000
const NEW_SIZE_FRAME_LIMIT_MS = 500
const FRAME_WAIT_WORLD_NAME = 'orca-viewport-frame-wait'
// Covers both waits plus a slow viewport reply.
const VIEWPORT_CHANGE_HOLD_LIMIT_MS = 5_000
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
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms)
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

// CDP, not executeJavaScript: Electron holds that until the page stops loading. An isolated world,
// so a page that replaces requestAnimationFrame cannot end the wait before anything is drawn.
async function waitForTwoFrames(page: WebContents): Promise<void> {
  const tree = await page.debugger.sendCommand('Page.getFrameTree')
  const world = await page.debugger.sendCommand('Page.createIsolatedWorld', {
    frameId: tree.frameTree.frame.id,
    worldName: FRAME_WAIT_WORLD_NAME
  })
  await page.debugger.sendCommand('Runtime.evaluate', {
    expression: TWO_FRAMES_SCRIPT,
    contextId: world.executionContextId,
    awaitPromise: true,
    returnByValue: true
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
  let expired = false
  let releaseLease = (): void => {}
  const run = (async () => {
    const pendingCaptures = [...gate.captures]
    await settleWithin(Promise.allSettled(pendingCaptures), CAPTURE_SETTLE_LIMIT_MS)
    // A capture still pending past the limit is hung; later changes must not wait on it again.
    for (const capture of pendingCaptures) {
      gate.captures.delete(capture)
    }
    // Hold a publication lease so 1 fps unwatched offscreen pages ramp to 60 fps during the two-frame fence.
    if (!expired && !page.isDestroyed() && typeof page.setBackgroundThrottling === 'function') {
      const release = rendererPublicationThrottle.acquire(page)
      let released = false
      const releaseOnce = (): void => {
        if (released) {
          return
        }
        released = true
        page.off?.('destroyed', releaseOnce)
        release()
      }
      releaseLease = releaseOnce
      page.once?.('destroyed', releaseOnce)
    }
    try {
      const result = await change()
      if (!page.isDestroyed() && page.debugger.isAttached()) {
        await settleWithin(waitForTwoFrames(page), NEW_SIZE_FRAME_LIMIT_MS)
      }
      return result
    } finally {
      releaseLease()
    }
  })()
  // A change whose reply stalls must not hold this page's captures, lease, or later changes forever.
  const held = settleWithin(run, VIEWPORT_CHANGE_HOLD_LIMIT_MS)
  gate.viewportChange = held
  void held.then(() => {
    expired = true
    releaseLease()
    if (gate.viewportChange === held) {
      gate.viewportChange = null
    }
  })
  return run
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
