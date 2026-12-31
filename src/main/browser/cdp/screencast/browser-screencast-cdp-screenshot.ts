import { isPlainRecord } from '#shared/validation/plain-record'
import type { BrowserScreencastOptions } from './browser-screencast-stream-types'
import { positiveInteger, screencastScreenshotScale } from './browser-screencast-viewport-fit'

const MAX_SCROLLED_CAPTURE_ATTEMPTS = 3
const MAX_SCROLL_OFFSET_READ_ATTEMPTS = 2
const SCROLLED_CAPTURE_RETRY_BUDGET_MS = 2_000

type PageCommand = (method: string, params?: Record<string, unknown>) => Promise<unknown>
type ScrollOffset = { x: number; y: number }

/** Clips are in DIPs, which page zoom scales away from the CSS pixels reported here. */
async function readScrollOffsetOnce(send: PageCommand): Promise<ScrollOffset | null> {
  try {
    const metrics = await send('Page.getLayoutMetrics')
    const viewport = isPlainRecord(metrics) ? metrics.cssVisualViewport : null
    if (!isPlainRecord(viewport)) {
      return null
    }
    const { pageX, pageY } = viewport
    const zoom = typeof viewport.zoom === 'number' && viewport.zoom > 0 ? viewport.zoom : 1
    return typeof pageX === 'number' && typeof pageY === 'number'
      ? { x: pageX * zoom, y: pageY * zoom }
      : null
  } catch {
    return null
  }
}

async function readScrollOffset(
  send: PageCommand,
  isStale: () => boolean,
  retryUntil?: number
): Promise<ScrollOffset | null> {
  for (let attempt = 0; attempt < MAX_SCROLL_OFFSET_READ_ATTEMPTS; attempt += 1) {
    if (isStale() || (attempt > 0 && retryUntil !== undefined && Date.now() >= retryUntil)) {
      return null
    }
    const offset = await readScrollOffsetOnce(send)
    if (offset) {
      return offset
    }
  }
  return null
}

/** Base64 image of what the page shows now; null when superseded, scrolled, or unreadable. */
export async function captureScreencastCdpScreenshot(
  options: BrowserScreencastOptions,
  send: PageCommand,
  isStale: () => boolean
): Promise<string | null> {
  const capture = async (clip?: Record<string, number>): Promise<string | null> => {
    const result = await send('Page.captureScreenshot', {
      format: options.format,
      ...(options.format === 'jpeg' ? { quality: options.quality } : {}),
      ...(clip ? { clip } : {}),
      captureBeyondViewport: false
    })
    return isPlainRecord(result) && typeof result.data === 'string' ? result.data : null
  }
  const width = positiveInteger(options.viewportWidth)
  const height = positiveInteger(options.viewportHeight)
  const scale = width && height ? screencastScreenshotScale(width, height, options) : 1
  // Why: a clip pins the page to a document position, so a scrolled page draws shifted down or blank.
  if (!width || !height || scale === 1) {
    return capture()
  }
  // Past the frame cap an unclipped capture reads beyond the drawn surface and tiles.
  const retryUntil = Date.now() + SCROLLED_CAPTURE_RETRY_BUDGET_MS
  let before = await readScrollOffset(send, isStale, retryUntil)
  for (let attempt = 0; before && attempt < MAX_SCROLLED_CAPTURE_ATTEMPTS; attempt += 1) {
    // Queued resizes and stop wait for this capture, so never start another they would discard.
    if (isStale() || (attempt > 0 && Date.now() >= retryUntil)) {
      return null
    }
    const data = await capture({ ...before, width, height, scale })
    if (!data || isStale()) {
      return null
    }
    // A finished capture is worth one more verification read even past the retry budget.
    const after = await readScrollOffset(send, isStale, attempt === 0 ? undefined : retryUntil)
    if (after?.x === before.x && after.y === before.y) {
      return data
    }
    before = after
  }
  return null
}
