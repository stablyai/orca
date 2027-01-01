import { decodePngRgba, encodePngRgba } from './cdp-png-codec'
import {
  MAX_STITCH_EDGE_PX,
  MAX_STITCH_PIXELS,
  type ScreenshotStitchOutputFormat,
  type ScreenshotStitchPlan
} from './cdp-screenshot-stitch-worker-protocol'

type StitchedScreenshotOutput = {
  format: ScreenshotStitchOutputFormat
  width: number
  height: number
  bytes: Uint8Array
}

type TileSpan = ScreenshotStitchPlan['rows'][number]

function assertSpanInside(
  span: TileSpan,
  canvasEdge: number,
  axis: 'row' | 'column',
  index: number
): void {
  if (
    !Number.isInteger(span.offset) ||
    !Number.isInteger(span.size) ||
    span.offset < 0 ||
    span.size < 0 ||
    span.offset + span.size > canvasEdge
  ) {
    throw new Error(`Invalid tile ${axis} span at index ${index}`)
  }
}

/** Copies a tile to its place; a tile a pixel short repeats its edge. */
function drawTile(
  canvas: Uint8Array,
  canvasWidth: number,
  column: TileSpan,
  row: TileSpan,
  tile: ReturnType<typeof decodePngRgba>
): void {
  const { width: tileWidth, height: tileHeight, rgba } = tile
  const copyWidth = Math.min(column.size, tileWidth)
  const copyBytes = copyWidth * 4
  for (let line = 0; line < row.size; line++) {
    const source = Math.min(line, tileHeight - 1) * tileWidth * 4
    const target = ((row.offset + line) * canvasWidth + column.offset) * 4
    canvas.set(rgba.subarray(source, source + copyBytes), target)
    if (copyWidth < column.size) {
      const edgeOffset = source + (copyWidth - 1) * 4
      const r = rgba[edgeOffset]
      const g = rgba[edgeOffset + 1]
      const b = rgba[edgeOffset + 2]
      const a = rgba[edgeOffset + 3]
      for (let pixel = copyWidth; pixel < column.size; pixel++) {
        const dst = target + pixel * 4
        canvas[dst] = r
        canvas[dst + 1] = g
        canvas[dst + 2] = b
        canvas[dst + 3] = a
      }
    }
  }
}

// Electron nativeImage.createFromBitmap expects BGRA byte order.
function swapRedAndBlue(pixels: Uint8Array): void {
  for (let i = 0; i < pixels.length; i += 4) {
    const r = pixels[i]
    pixels[i] = pixels[i + 2]
    pixels[i + 2] = r
  }
}

/** Stitches decoded PNG tiles onto one canvas. */
export function stitchPngTiles(
  plan: ScreenshotStitchPlan,
  tiles: Uint8Array[][],
  outputFormat: ScreenshotStitchOutputFormat
): StitchedScreenshotOutput {
  const width = plan.columns.reduce((sum, column) => sum + column.size, 0)
  const height = plan.rows.reduce((sum, row) => sum + row.size, 0)
  if (
    width < 1 ||
    height < 1 ||
    width > MAX_STITCH_EDGE_PX ||
    height > MAX_STITCH_EDGE_PX ||
    width * height > MAX_STITCH_PIXELS
  ) {
    throw new Error(`Stitched screenshot size out of bounds: ${width}x${height}`)
  }
  if (tiles.length !== plan.rows.length) {
    throw new Error(`Expected ${plan.rows.length} tile rows, got ${tiles.length}`)
  }
  const canvas = new Uint8Array(width * height * 4)
  for (let rowIndex = 0; rowIndex < plan.rows.length; rowIndex++) {
    const row = plan.rows[rowIndex]
    assertSpanInside(row, height, 'row', rowIndex)
    const tileRow = tiles[rowIndex]
    if (!tileRow || tileRow.length !== plan.columns.length) {
      throw new Error(`Missing tile row ${rowIndex}`)
    }
    for (let columnIndex = 0; columnIndex < plan.columns.length; columnIndex++) {
      const column = plan.columns[columnIndex]
      assertSpanInside(column, width, 'column', columnIndex)
      if (row.size === 0 || column.size === 0) {
        continue
      }
      drawTile(canvas, width, column, row, decodePngRgba(tileRow[columnIndex]))
    }
  }
  if (outputFormat === 'png') {
    return { format: 'png', width, height, bytes: encodePngRgba(width, height, canvas) }
  }
  swapRedAndBlue(canvas)
  return { format: 'bgra', width, height, bytes: canvas }
}
