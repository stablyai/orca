// Exact palette extraction and median-cut 256-color palette quantization for compact APNG encoding.

export type ApngFrameInput = {
  rgba: Uint8Array
  delayCs: number
}

export type ApngRect = { x: number; y: number; width: number; height: number }

export type ApngPalette = {
  rgb: Uint8Array
  alpha: Uint8Array | null
  count: number
}

type ColorBucket = { r: number; g: number; b: number; count: number }

/** Returns a lossless <= 256-entry palette when every frame uses at most 256 unique RGBA colors. */
export function extractExactPalette(
  frames: readonly ApngFrameInput[]
): { palette: ApngPalette; colorToIndex: Map<number, number> } | null {
  const seen = new Map<number, [number, number, number, number]>()
  for (const frame of frames) {
    const rgba = frame.rgba
    for (let i = 0; i < rgba.byteLength; i += 4) {
      const a = rgba[i + 3]!
      const r = a === 0 ? 0 : rgba[i]!
      const g = a === 0 ? 0 : rgba[i + 1]!
      const b = a === 0 ? 0 : rgba[i + 2]!
      const key = (((r << 24) >>> 0) | (g << 16) | (b << 8) | a) >>> 0
      if (!seen.has(key)) {
        if (seen.size >= 256) {
          return null
        }
        seen.set(key, [r, g, b, a])
      }
    }
  }

  // Place entries with alpha < 255 first so trailing opaque entries can be omitted from tRNS.
  const entries = [...seen.entries()].sort((left, right) => left[1][3] - right[1][3])
  const count = entries.length
  const rgb = new Uint8Array(count * 3)
  const colorToIndex = new Map<number, number>()
  let lastAlphaIndex = -1
  for (let idx = 0; idx < count; idx += 1) {
    const [key, [r, g, b, a]] = entries[idx]!
    rgb[idx * 3] = r
    rgb[idx * 3 + 1] = g
    rgb[idx * 3 + 2] = b
    colorToIndex.set(key, idx)
    if (a < 255) {
      lastAlphaIndex = idx
    }
  }
  const alpha =
    lastAlphaIndex >= 0
      ? Uint8Array.from(entries.slice(0, lastAlphaIndex + 1), (entry) => entry[1][3])
      : null
  return { palette: { rgb, alpha, count }, colorToIndex }
}

/** Builds a shared <= `maxEntries`-color median-cut palette (reserving index 0 for transparency when present). */
export function buildQuantizedPalette(
  frames: readonly ApngFrameInput[],
  maxEntries = 256
): {
  palette: ApngPalette
  hasTransparent: boolean
  lut: Uint8Array
} {
  const hist = new Uint32Array(32768)
  const sumR = new Float64Array(32768)
  const sumG = new Float64Array(32768)
  const sumB = new Float64Array(32768)
  let hasTransparent = false

  for (const frame of frames) {
    const rgba = frame.rgba
    for (let i = 0; i < rgba.byteLength; i += 4) {
      if (rgba[i + 3]! < 128) {
        hasTransparent = true
        continue
      }
      const r = rgba[i]!
      const g = rgba[i + 1]!
      const b = rgba[i + 2]!
      const idx = ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3)
      hist[idx]! += 1
      sumR[idx]! += r
      sumG[idx]! += g
      sumB[idx]! += b
    }
  }

  const buckets: ColorBucket[] = []
  for (let i = 0; i < 32768; i += 1) {
    const count = hist[i]!
    if (count > 0) {
      buckets.push({
        r: Math.round(sumR[i]! / count),
        g: Math.round(sumG[i]! / count),
        b: Math.round(sumB[i]! / count),
        count
      })
    }
  }

  const clampedEntries = Math.max(2, Math.min(256, maxEntries))
  const maxColors = hasTransparent ? clampedEntries - 1 : clampedEntries
  const boxes: ColorBucket[][] = buckets.length > 0 ? [buckets] : []
  while (boxes.length < maxColors) {
    let bestBoxIndex = -1
    let bestRange = -1
    let bestChannel: 'r' | 'g' | 'b' = 'r'
    for (let i = 0; i < boxes.length; i += 1) {
      const box = boxes[i]!
      if (box.length < 2) {
        continue
      }
      let minR = 255
      let maxR = 0
      let minG = 255
      let maxG = 0
      let minB = 255
      let maxB = 0
      for (const entry of box) {
        if (entry.r < minR) {
          minR = entry.r
        }
        if (entry.r > maxR) {
          maxR = entry.r
        }
        if (entry.g < minG) {
          minG = entry.g
        }
        if (entry.g > maxG) {
          maxG = entry.g
        }
        if (entry.b < minB) {
          minB = entry.b
        }
        if (entry.b > maxB) {
          maxB = entry.b
        }
      }
      const rRange = maxR - minR
      const gRange = maxG - minG
      const bRange = maxB - minB
      const range = Math.max(rRange, gRange, bRange)
      if (range > bestRange) {
        bestRange = range
        bestBoxIndex = i
        bestChannel = rRange >= gRange && rRange >= bRange ? 'r' : gRange >= bRange ? 'g' : 'b'
      }
    }
    if (bestBoxIndex === -1 || bestRange === 0) {
      break
    }
    const box = boxes[bestBoxIndex]!
    box.sort((a, b) => a[bestChannel] - b[bestChannel])
    let total = 0
    for (const entry of box) {
      total += entry.count
    }
    let acc = 0
    let split = 1
    for (let i = 0; i < box.length - 1; i += 1) {
      acc += box[i]!.count
      if (acc * 2 >= total) {
        split = i + 1
        break
      }
    }
    boxes.splice(bestBoxIndex, 1, box.slice(0, split), box.slice(split))
  }

  const offset = hasTransparent ? 1 : 0
  const count = Math.max(1, offset + boxes.length)
  const rgb = new Uint8Array(count * 3)
  for (let i = 0; i < boxes.length; i += 1) {
    let total = 0
    let r = 0
    let g = 0
    let b = 0
    for (const entry of boxes[i]!) {
      total += entry.count
      r += entry.r * entry.count
      g += entry.g * entry.count
      b += entry.b * entry.count
    }
    const slot = (offset + i) * 3
    rgb[slot] = Math.round(r / total)
    rgb[slot + 1] = Math.round(g / total)
    rgb[slot + 2] = Math.round(b / total)
  }

  const lut = new Uint8Array(32768)
  for (let idx = 0; idx < 32768; idx += 1) {
    if (hist[idx] === 0) {
      continue
    }
    const r = ((idx >> 10) & 31) * 8 + 4
    const g = ((idx >> 5) & 31) * 8 + 4
    const b = (idx & 31) * 8 + 4
    let bestIdx = offset
    let bestDist = Infinity
    for (let p = offset; p < count; p += 1) {
      const dr = r - rgb[p * 3]!
      const dg = g - rgb[p * 3 + 1]!
      const db = b - rgb[p * 3 + 2]!
      const dist = dr * dr + dg * dg + db * db
      if (dist < bestDist) {
        bestDist = dist
        bestIdx = p
      }
    }
    lut[idx] = bestIdx
  }

  return {
    palette: { rgb, alpha: hasTransparent ? new Uint8Array([0]) : null, count },
    hasTransparent,
    lut
  }
}

export function mapExactIndexed(
  rgba: Uint8Array,
  width: number,
  rect: ApngRect,
  colorToIndex: Map<number, number>
): Uint8Array {
  const out = new Uint8Array(rect.width * rect.height)
  let dst = 0
  for (let row = 0; row < rect.height; row += 1) {
    const rowStart = ((rect.y + row) * width + rect.x) * 4
    for (let col = 0; col < rect.width; col += 1) {
      const i = rowStart + col * 4
      const a = rgba[i + 3]!
      const key =
        a === 0
          ? 0
          : (((rgba[i]! << 24) >>> 0) | (rgba[i + 1]! << 16) | (rgba[i + 2]! << 8) | a) >>> 0
      out[dst++] = colorToIndex.get(key) ?? 0
    }
  }
  return out
}

export function mapQuantizedIndexed(
  rgba: Uint8Array,
  width: number,
  rect: ApngRect,
  hasTransparent: boolean,
  lut: Uint8Array
): Uint8Array {
  const out = new Uint8Array(rect.width * rect.height)
  let dst = 0
  for (let row = 0; row < rect.height; row += 1) {
    const rowStart = ((rect.y + row) * width + rect.x) * 4
    for (let col = 0; col < rect.width; col += 1) {
      const i = rowStart + col * 4
      if (hasTransparent && rgba[i + 3]! < 128) {
        out[dst++] = 0
      } else {
        const key = ((rgba[i]! >> 3) << 10) | ((rgba[i + 1]! >> 3) << 5) | (rgba[i + 2]! >> 3)
        out[dst++] = lut[key]!
      }
    }
  }
  return out
}
