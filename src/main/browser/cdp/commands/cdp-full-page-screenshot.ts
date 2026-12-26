import { nativeImage, type WebContents } from 'electron'
import type { CapturePaintHold } from '../debugger/guest-paint-hold'
import type { CaptureRect, CaptureViewport } from './cdp-capture-scale'
import {
  captureUntilDrawn,
  SCREENSHOT_TIMEOUT_MESSAGE,
  SCREENSHOT_TIMEOUT_MS
} from './cdp-screenshot'
import { measureCaptureViewport } from './cdp-capture-viewport-measurement'
import { stitchScreenshotTilesViaWorker } from './cdp-screenshot-stitch-client'
import { MAX_STITCH_EDGE_PX, MAX_STITCH_PIXELS } from './cdp-screenshot-stitch-worker-protocol'

export const MAX_FULL_PAGE_EDGE_PX = MAX_STITCH_EDGE_PX
export const MAX_FULL_PAGE_PIXELS = MAX_STITCH_PIXELS
// Each tile is a capture of its own; keeps a long page in a small pane under the CLI's timeout.
export const MAX_FULL_PAGE_TILES = 32
const MAX_SHRINK_ITERATIONS = 32
// Stops issuing tiles in time for stitching before the CLI's 60-second request timeout.
const FULL_PAGE_TIMEOUT_MS = 50_000
// Keep tiled viewport captures + stitching strictly below agent-browser's 30-second command timeout.
const TILED_VIEWPORT_TIMEOUT_MS = 25_000
const STITCH_BUDGET_RESERVE_MS = 4_000

/** CSS pixels a tile asks for, and the device pixels it fills in the stitched image. */
export type Span = { start: number; length: number; offset: number; size: number }

export type FullPageTilePlan = {
  originX: number
  originY: number
  scale: number
  columns: Span[]
  rows: Span[]
}

function spans(
  total: number,
  maxTilePx: number | null,
  fallbackStep: number,
  pixelsPerCssPixel: number
): Span[] {
  const edge = (css: number): number => Math.round(css * pixelsPerCssPixel)
  if (maxTilePx !== null && Math.ceil(total * pixelsPerCssPixel - 1e-6) <= maxTilePx) {
    return [{ start: 0, length: total, offset: 0, size: edge(total) }]
  }
  const rawStep = maxTilePx !== null ? maxTilePx / pixelsPerCssPixel : fallbackStep
  const wholeStep = Math.floor(rawStep)
  // Each tile overlaps the next by one CSS pixel, so its rounded edge never leaves a gap.
  const advance = wholeStep >= 2 ? wholeStep - 1 : 1
  const maxLength = wholeStep >= 2 ? advance + 1 : 1
  const out: Span[] = []
  for (let start = 0; ; start += advance) {
    const length = Math.min(maxLength, total - start)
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

/** Plans tiles over `rect` so each tile fits inside the drawn surface without wrapping. */
export function planCaptureTiles(rect: CaptureRect, viewport: CaptureViewport): FullPageTilePlan {
  const totalWidth = Math.max(1, Math.ceil(rect.width))
  const totalHeight = Math.max(1, Math.ceil(rect.height))
  const surface =
    viewport.surface && viewport.surface.width >= 1 && viewport.surface.height >= 1
      ? viewport.surface
      : null
  const imageWidth = totalWidth * viewport.pixelsPerCssPixel
  const imageHeight = totalHeight * viewport.pixelsPerCssPixel
  let shrink = Math.min(
    1,
    MAX_FULL_PAGE_EDGE_PX / imageWidth,
    MAX_FULL_PAGE_EDGE_PX / imageHeight,
    Math.sqrt(MAX_FULL_PAGE_PIXELS / (imageWidth * imageHeight))
  )
  let plan: FullPageTilePlan = {
    originX: rect.x,
    originY: rect.y,
    scale: viewport.scale * shrink,
    columns: [],
    rows: []
  }
  for (let attempt = 0; attempt < MAX_SHRINK_ITERATIONS; attempt++) {
    const pixelsPerCssPixel = viewport.pixelsPerCssPixel * shrink
    plan = {
      originX: rect.x,
      originY: rect.y,
      scale: viewport.scale * shrink,
      columns: spans(
        totalWidth,
        surface ? surface.width : null,
        viewport.viewport.width,
        pixelsPerCssPixel
      ),
      rows: spans(
        totalHeight,
        surface ? surface.height : null,
        viewport.viewport.height,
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

/** Tiles whose images fit the drawn surface: a webview guest draws only its pane and window, so a larger clip repeats it. */
export function planFullPageTiles(viewport: CaptureViewport): FullPageTilePlan {
  return planCaptureTiles(
    { x: 0, y: 0, width: viewport.contentWidth, height: viewport.contentHeight },
    viewport
  )
}

async function captureTiledRegion(
  webContents: WebContents,
  plan: FullPageTilePlan,
  format: 'png' | 'jpeg',
  quality: number | undefined,
  holdPaint: CapturePaintHold,
  timeoutMs: number
): Promise<{ data: string; format: 'png' | 'jpeg' }> {
  if (
    plan.columns.every((column) => column.size === 0) ||
    plan.rows.every((row) => row.size === 0)
  ) {
    throw new Error('The page is too large to capture as one image.')
  }
  const deadline = Date.now() + timeoutMs
  const single = plan.rows.length === 1 && plan.columns.length === 1
  const tiles: Uint8Array[][] = []
  // Sequential: a capture sent while a clipped one is pending leaves its emulation applied.
  for (const row of plan.rows) {
    const tileRow: Uint8Array[] = []
    for (const column of plan.columns) {
      const remainingForTiles = deadline - Date.now() - (single ? 0 : STITCH_BUDGET_RESERVE_MS)
      if (remainingForTiles <= 0) {
        throw new Error(SCREENSHOT_TIMEOUT_MESSAGE)
      }
      const requestParams: Record<string, unknown> = {
        format: single ? format : 'png',
        captureBeyondViewport: true,
        clip: {
          x: plan.originX + column.start,
          y: plan.originY + row.start,
          width: column.length,
          height: row.length,
          scale: plan.scale
        }
      }
      if (single && format === 'jpeg' && quality !== undefined) {
        requestParams.quality = quality
      }
      const frame = await captureUntilDrawn(
        webContents,
        requestParams,
        holdPaint,
        Math.min(SCREENSHOT_TIMEOUT_MS, remainingForTiles)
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
    .toJPEG(quality ?? 90)
  return { data: encoded.toString('base64'), format: 'jpeg' }
}

/** Captures an oversized emulated viewport in surface-sized tiles so pixels stay sharp without wrapping. */
export function captureOversizedViewportScreenshot(
  webContents: WebContents,
  viewport: CaptureViewport,
  format: 'png' | 'jpeg',
  quality: number | undefined,
  holdPaint: CapturePaintHold
): Promise<{ data: string; format: 'png' | 'jpeg' }> {
  return captureTiledRegion(
    webContents,
    planCaptureTiles(viewport.viewport, viewport),
    format,
    quality,
    holdPaint,
    TILED_VIEWPORT_TIMEOUT_MS
  )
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
    const viewport = await measureCaptureViewport(webContents, SCREENSHOT_TIMEOUT_MS)
    if (!viewport) {
      throw new Error('Unable to determine full-page screenshot bounds')
    }
    return await captureTiledRegion(
      webContents,
      planFullPageTiles(viewport),
      format,
      undefined,
      holdPaint,
      FULL_PAGE_TIMEOUT_MS
    )
  } finally {
    release()
  }
}
