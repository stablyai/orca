import { nativeImage, type WebContents } from 'electron'
import type { CapturePaintHold } from '../debugger/guest-paint-hold'
import type { CaptureViewport } from './cdp-capture-scale'
import {
  captureUntilDrawn,
  measureCaptureViewport,
  SCREENSHOT_TIMEOUT_MESSAGE
} from './cdp-screenshot'
import { stitchScreenshotTilesViaWorker } from './cdp-screenshot-stitch-client'
import { MAX_STITCH_EDGE_PX, MAX_STITCH_PIXELS } from './cdp-screenshot-stitch-worker-protocol'

// Bounds the stitched bitmap; 16384 is also Chromium's largest texture edge.
const MAX_FULL_PAGE_EDGE_PX = MAX_STITCH_EDGE_PX
// Caps worker heap and transfer payload; 32 MP is a 128 MB RGBA canvas.
const MAX_FULL_PAGE_PIXELS = MAX_STITCH_PIXELS
// Each tile is a capture of its own; keeps a long page in a small pane under the CLI's timeout.
const MAX_FULL_PAGE_TILES = 32
const MAX_SHRINK_ITERATIONS = 32
// Stops issuing tiles in time for one last tile to finish before the CLI's 60-second request timeout.
const FULL_PAGE_TIMEOUT_MS = 45_000
const STITCH_BUDGET_RESERVE_MS = 4_000

/** CSS pixels a tile asks for, and the device pixels it fills in the stitched image. */
type Span = { start: number; length: number; offset: number; size: number }

type FullPageTilePlan = { scale: number; columns: Span[]; rows: Span[] }

function spans(total: number, step: number, pixelsPerCssPixel: number): Span[] {
  // Each tile overlaps the next by one CSS pixel, so its rounded edge never leaves a gap.
  const advance = Math.max(1, Math.floor(step) - 1)
  const edge = (css: number): number => Math.round(css * pixelsPerCssPixel)
  const out: Span[] = []
  for (let start = 0; ; start += advance) {
    const length = Math.min(advance + 1, total - start)
    const last = start + length >= total
    out.push({
      start,
      length,
      offset: edge(start),
      size: edge(last ? total : start + advance) - edge(start)
    })
    if (last) {
      break
    }
  }
  return out
}

/** Tiles whose images fit the drawn surface: a webview guest draws only its pane, so a taller clip repeats it. */
export function planFullPageTiles(viewport: CaptureViewport): FullPageTilePlan {
  const { contentWidth, contentHeight, surface } = viewport
  const imageWidth = contentWidth * viewport.pixelsPerCssPixel
  const imageHeight = contentHeight * viewport.pixelsPerCssPixel
  let shrink = Math.min(
    1,
    MAX_FULL_PAGE_EDGE_PX / imageWidth,
    MAX_FULL_PAGE_EDGE_PX / imageHeight,
    Math.sqrt(MAX_FULL_PAGE_PIXELS / (imageWidth * imageHeight))
  )
  for (let attempt = 0; attempt < MAX_SHRINK_ITERATIONS; attempt++) {
    const pixelsPerCssPixel = viewport.pixelsPerCssPixel * shrink
    const plan = {
      scale: viewport.scale * shrink,
      columns: spans(
        contentWidth,
        surface ? surface.width / pixelsPerCssPixel : viewport.viewport.width,
        pixelsPerCssPixel
      ),
      rows: spans(
        contentHeight,
        surface ? surface.height / pixelsPerCssPixel : viewport.viewport.height,
        pixelsPerCssPixel
      )
    }
    const tiles = plan.columns.length * plan.rows.length
    const outputWidth = plan.columns.reduce((sum, column) => sum + column.size, 0)
    const outputHeight = plan.rows.reduce((sum, row) => sum + row.size, 0)
    const fitsOutputBudget =
      outputWidth <= MAX_FULL_PAGE_EDGE_PX &&
      outputHeight <= MAX_FULL_PAGE_EDGE_PX &&
      outputWidth * outputHeight <= MAX_FULL_PAGE_PIXELS
    // Without a surface the tiles stay viewport-sized whatever the scale, so shrinking cannot help.
    if (fitsOutputBudget && (tiles <= MAX_FULL_PAGE_TILES || !surface)) {
      return plan
    }
    shrink *= !fitsOutputBudget
      ? Math.min(
          outputWidth > MAX_FULL_PAGE_EDGE_PX ? MAX_FULL_PAGE_EDGE_PX / outputWidth : 1,
          outputHeight > MAX_FULL_PAGE_EDGE_PX ? MAX_FULL_PAGE_EDGE_PX / outputHeight : 1,
          outputWidth * outputHeight > MAX_FULL_PAGE_PIXELS
            ? Math.sqrt(MAX_FULL_PAGE_PIXELS / (outputWidth * outputHeight))
            : 1
        ) * 0.999
      : Math.sqrt(MAX_FULL_PAGE_TILES / tiles) * 0.99
  }
  throw new Error('The page is too large to capture as one image.')
}

export async function captureFullPageScreenshot(
  webContents: WebContents,
  format: 'png' | 'jpeg',
  holdPaint: CapturePaintHold
): Promise<{ data: string; format: 'png' | 'jpeg' }> {
  if (webContents.isDestroyed()) {
    throw new Error('WebContents destroyed')
  }
  if (!webContents.debugger.isAttached()) {
    throw new Error('Debugger not attached')
  }

  const release = holdPaint()
  try {
    const viewport = await measureCaptureViewport(webContents)
    if (!viewport) {
      throw new Error('Unable to determine full-page screenshot bounds')
    }
    const plan = planFullPageTiles(viewport)
    if (
      plan.columns.every((column) => column.size === 0) ||
      plan.rows.every((row) => row.size === 0)
    ) {
      throw new Error('The page is too large to capture as one image.')
    }
    const deadline = Date.now() + FULL_PAGE_TIMEOUT_MS
    const single = plan.rows.length === 1 && plan.columns.length === 1
    const tiles: Uint8Array[][] = []
    // Sequential: a capture sent while a clipped one is pending leaves its emulation applied.
    for (const row of plan.rows) {
      const tileRow: Uint8Array[] = []
      for (const column of plan.columns) {
        if (Date.now() > deadline - (single ? 0 : STITCH_BUDGET_RESERVE_MS)) {
          throw new Error(SCREENSHOT_TIMEOUT_MESSAGE)
        }
        const frame = await captureUntilDrawn(
          webContents,
          {
            format: single ? format : 'png',
            captureBeyondViewport: true,
            clip: {
              x: column.start,
              y: row.start,
              width: column.length,
              height: row.length,
              scale: plan.scale
            }
          },
          holdPaint
        )
        if (!frame) {
          throw new Error(SCREENSHOT_TIMEOUT_MESSAGE)
        }
        if (single) {
          return { data: frame.data, format }
        }
        tileRow.push(Buffer.from(frame.data, 'base64'))
      }
      tiles.push(tileRow)
    }
    const stitched = await stitchScreenshotTilesViaWorker(
      {
        columns: plan.columns.map(({ offset, size }) => ({ offset, size })),
        rows: plan.rows.map(({ offset, size }) => ({ offset, size }))
      },
      tiles,
      format === 'jpeg' ? 'bgra' : 'png',
      Math.max(1_000, deadline - Date.now())
    )
    const stitchedBuffer = Buffer.from(
      stitched.bytes.buffer,
      stitched.bytes.byteOffset,
      stitched.bytes.byteLength
    )
    if (stitched.format === 'png') {
      return { data: stitchedBuffer.toString('base64'), format: 'png' }
    }
    const encoded = nativeImage
      .createFromBitmap(stitchedBuffer, {
        width: stitched.width,
        height: stitched.height
      })
      .toJPEG(90)
    return { data: encoded.toString('base64'), format: 'jpeg' }
  } finally {
    release()
  }
}
