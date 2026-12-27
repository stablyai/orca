import { decodePngRgba, encodePngRgba } from './cdp-png-codec'
import {
  MAX_STITCH_EDGE_PX,
  MAX_STITCH_PIXELS,
  type ScreenshotStitchOutputFormat,
  type ScreenshotStitchPlan
} from './cdp-screenshot-stitch-worker-protocol'

export type StitchedScreenshotOutput = {
  format: ScreenshotStitchOutputFormat
  width: number
  height: number
  bytes: Uint8Array
}

/** Stitches decoded PNG tiles onto one canvas; a tile a pixel short repeats its edge. */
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
    if (
      !Number.isInteger(row.offset) ||
      !Number.isInteger(row.size) ||
      row.offset < 0 ||
      row.size < 0 ||
      row.offset + row.size > height
    ) {
      throw new Error(`Invalid tile row span at index ${rowIndex}`)
    }
    const tileRow = tiles[rowIndex]
    if (!tileRow || tileRow.length !== plan.columns.length) {
      throw new Error(`Missing tile row ${rowIndex}`)
    }
    for (let columnIndex = 0; columnIndex < plan.columns.length; columnIndex++) {
      const column = plan.columns[columnIndex]
      if (
        !Number.isInteger(column.offset) ||
        !Number.isInteger(column.size) ||
        column.offset < 0 ||
        column.size < 0 ||
        column.offset + column.size > width
      ) {
        throw new Error(`Invalid tile column span at index ${columnIndex}`)
      }
      if (row.size === 0 || column.size === 0) {
        continue
      }
      const { width: tileWidth, height: tileHeight, rgba } = decodePngRgba(tileRow[columnIndex])
      const copyWidth = Math.min(column.size, tileWidth)
      const copyBytes = copyWidth * 4
      for (let line = 0; line < row.size; line++) {
        const source = Math.min(line, tileHeight - 1) * tileWidth * 4
        const target = ((row.offset + line) * width + column.offset) * 4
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
  }
  if (outputFormat === 'png') {
    return { format: 'png', width, height, bytes: encodePngRgba(width, height, canvas) }
  }
  // Electron nativeImage.createFromBitmap expects BGRA byte order.
  for (let i = 0; i < canvas.length; i += 4) {
    const r = canvas[i]
    canvas[i] = canvas[i + 2]
    canvas[i + 2] = r
  }
  return { format: 'bgra', width, height, bytes: canvas }
}
