import { zlibSync } from 'fflate'

export type SketchRgb = readonly [number, number, number]

export type SketchStroke = {
  readonly color: SketchRgb
  /** Line width in canvas points. */
  readonly width: number
  /** Flat x,y pairs in canvas points. */
  readonly points: readonly number[]
}

export type SketchSize = { readonly width: number; readonly height: number }

/** A palette colour as channels; the palette's sketch colours are all `#rrggbb`. */
export function sketchRgbFromHex(hex: string): SketchRgb {
  const value = Number.parseInt(hex.slice(1), 16)
  return [(value >> 16) & 0xff, (value >> 8) & 0xff, value & 0xff]
}

/** Long edge of the PNG: sharp on a tablet, and small enough to rasterize on the JS thread. */
export const SKETCH_EXPORT_MAX_EDGE = 1600
const SKETCH_EXPORT_MAX_SCALE = 2
const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]

let crcTable: Uint32Array | null = null

function crc32(bytes: Uint8Array): number {
  if (!crcTable) {
    crcTable = new Uint32Array(256)
    for (let n = 0; n < 256; n += 1) {
      let c = n
      for (let k = 0; k < 8; k += 1) {
        c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
      }
      crcTable[n] = c >>> 0
    }
  }
  let crc = 0xffffffff
  for (let index = 0; index < bytes.length; index += 1) {
    crc = crcTable[(crc ^ bytes[index]!) & 0xff]! ^ (crc >>> 8)
  }
  return (crc ^ 0xffffffff) >>> 0
}

function pngChunk(type: string, data: Uint8Array): Uint8Array {
  const chunk = new Uint8Array(12 + data.length)
  const view = new DataView(chunk.buffer)
  view.setUint32(0, data.length)
  for (let index = 0; index < 4; index += 1) {
    chunk[4 + index] = type.charCodeAt(index)
  }
  chunk.set(data, 8)
  view.setUint32(8 + data.length, crc32(chunk.subarray(4, 8 + data.length)))
  return chunk
}

export function sketchExportSize(canvas: SketchSize): SketchSize & { readonly scale: number } {
  const longEdge = Math.max(canvas.width, canvas.height, 1)
  const scale = Math.min(SKETCH_EXPORT_MAX_SCALE, SKETCH_EXPORT_MAX_EDGE / longEdge)
  return {
    scale,
    width: Math.max(1, Math.round(canvas.width * scale)),
    height: Math.max(1, Math.round(canvas.height * scale))
  }
}

/** Strokes on the background as RGB rows, each led by PNG's filter byte (0, none). */
function rasterizeSketch(
  strokes: readonly SketchStroke[],
  background: SketchRgb,
  width: number,
  height: number,
  scale: number
): Uint8Array {
  const stride = width * 3 + 1
  const rows = new Uint8Array(stride * height)
  for (let y = 0; y < height; y += 1) {
    const row = y * stride + 1
    for (let x = 0; x < width; x += 1) {
      rows.set(background, row + x * 3)
    }
  }
  // One stroke's coverage, so its overlapping segments don't darken its own soft edge.
  const coverage = new Uint8Array(width * height)
  for (const stroke of strokes) {
    const radius = Math.max(0.5, (stroke.width * scale) / 2)
    const reach = radius + 1
    let left = width
    let top = height
    let right = -1
    let bottom = -1
    const pairs = stroke.points.length >> 1
    for (let index = 0; index < pairs; index += 1) {
      const ax = stroke.points[index * 2]! * scale
      const ay = stroke.points[index * 2 + 1]! * scale
      // A tap is one point: its own segment draws the dot.
      const next = index + 1 < pairs ? index + 1 : index
      if (next === index && pairs > 1) {
        break
      }
      const bx = stroke.points[next * 2]! * scale
      const by = stroke.points[next * 2 + 1]! * scale
      const x0 = Math.max(0, Math.floor(Math.min(ax, bx) - reach))
      const x1 = Math.min(width - 1, Math.ceil(Math.max(ax, bx) + reach))
      const y0 = Math.max(0, Math.floor(Math.min(ay, by) - reach))
      const y1 = Math.min(height - 1, Math.ceil(Math.max(ay, by) + reach))
      if (x0 > x1 || y0 > y1) {
        continue
      }
      const dx = bx - ax
      const dy = by - ay
      const lengthSquared = dx * dx + dy * dy
      for (let y = y0; y <= y1; y += 1) {
        const py = y + 0.5 - ay
        for (let x = x0; x <= x1; x += 1) {
          const px = x + 0.5 - ax
          const along =
            lengthSquared === 0 ? 0 : Math.min(1, Math.max(0, (px * dx + py * dy) / lengthSquared))
          const distance = Math.hypot(px - along * dx, py - along * dy)
          const alpha = radius + 0.5 - distance
          if (alpha <= 0) {
            continue
          }
          const value = alpha >= 1 ? 255 : Math.round(alpha * 255)
          const at = y * width + x
          if (value > coverage[at]!) {
            coverage[at] = value
          }
        }
      }
      left = Math.min(left, x0)
      top = Math.min(top, y0)
      right = Math.max(right, x1)
      bottom = Math.max(bottom, y1)
    }
    const [red, green, blue] = stroke.color
    for (let y = top; y <= bottom; y += 1) {
      for (let x = left; x <= right; x += 1) {
        const at = y * width + x
        const value = coverage[at]!
        if (value === 0) {
          continue
        }
        coverage[at] = 0
        const pixel = y * stride + 1 + x * 3
        const alpha = value / 255
        rows[pixel] = Math.round(rows[pixel]! + (red - rows[pixel]!) * alpha)
        rows[pixel + 1] = Math.round(rows[pixel + 1]! + (green - rows[pixel + 1]!) * alpha)
        rows[pixel + 2] = Math.round(rows[pixel + 2]! + (blue - rows[pixel + 2]!) * alpha)
      }
    }
  }
  return rows
}

/** PNG bytes of the sketch on its background; drawn in JS so the page and native screens produce the same file. */
export function encodeSketchPng(
  strokes: readonly SketchStroke[],
  canvas: SketchSize,
  background: SketchRgb
): Uint8Array {
  const { width, height, scale } = sketchExportSize(canvas)
  const header = new Uint8Array(13)
  const view = new DataView(header.buffer)
  view.setUint32(0, width)
  view.setUint32(4, height)
  header[8] = 8
  // Colour type 2: 8-bit RGB, no alpha.
  header[9] = 2
  const chunks = [
    Uint8Array.from(PNG_SIGNATURE),
    pngChunk('IHDR', header),
    pngChunk(
      'IDAT',
      zlibSync(rasterizeSketch(strokes, background, width, height, scale), { level: 6 })
    ),
    pngChunk('IEND', new Uint8Array(0))
  ]
  const png = new Uint8Array(chunks.reduce((total, chunk) => total + chunk.length, 0))
  let offset = 0
  for (const chunk of chunks) {
    png.set(chunk, offset)
    offset += chunk.length
  }
  return png
}
