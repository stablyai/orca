import { isPlainRecord } from '../../../../shared/validation/plain-record'
import type { BrowserScreencastOptions } from './browser-screencast-stream-types'
import { positiveInteger, screencastScreenshotScale } from './browser-screencast-viewport-fit'

const MAX_SCROLLED_CAPTURE_ATTEMPTS = 3

type PageCommand = (method: string, params?: Record<string, unknown>) => Promise<unknown>
type ScrollOffset = { x: number; y: number }

/** Clips are in DIPs, which page zoom scales away from the CSS pixels reported here. */
async function readScrollOffset(send: PageCommand): Promise<ScrollOffset | null> {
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
}

/** Base64 image of what the page shows now; null when it scrolled during every attempt. */
export async function captureScreencastCdpScreenshot(
  options: BrowserScreencastOptions,
  send: PageCommand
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
  let before = await readScrollOffset(send)
  for (let attempt = 0; before && attempt < MAX_SCROLLED_CAPTURE_ATTEMPTS; attempt += 1) {
    const data = await capture({ ...before, width, height, scale })
    const after = await readScrollOffset(send)
    if (after?.x === before.x && after.y === before.y) {
      return data
    }
    before = after
  }
  return null
}
