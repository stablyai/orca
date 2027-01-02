// Exact palette extraction and median-cut 256-color palette quantization for compact APNG encoding.

export type ApngFrameInput = {
  rgba: Uint8Array
  delayNum: number
  delayDen?: number
}

export type ApngRect = { x: number; y: number; width: number; height: number }

export type ApngPalette = {
  rgb: Uint8Array
  alpha: Uint8Array | null
  count: number
}

const QUANT_HIST_SIZE = 65536

type ColorBucket = { idx: number; r: number; g: number; b: number; a: number; count: number }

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

function findBoxWidestChannel(box: readonly ColorBucket[]): {
  range: number
  channel: 'r' | 'g' | 'b' | 'a'
} {
  let minR = 255
  let maxR = 0
  let minG = 255
  let maxG = 0
  let minB = 255
  let maxB = 0
  let minA = 255
  let maxA = 0
  for (const entry of box) {
    minR = Math.min(minR, entry.r)
    maxR = Math.max(maxR, entry.r)
    minG = Math.min(minG, entry.g)
    maxG = Math.max(maxG, entry.g)
    minB = Math.min(minB, entry.b)
    maxB = Math.max(maxB, entry.b)
    minA = Math.min(minA, entry.a)
    maxA = Math.max(maxA, entry.a)
  }
  const rRange = maxR - minR
  const gRange = maxG - minG
  const bRange = maxB - minB
  const aRange = maxA - minA
  const range = Math.max(rRange, gRange, bRange, aRange)
  const channel =
    aRange >= rRange && aRange >= gRange && aRange >= bRange
      ? 'a'
      : rRange >= gRange && rRange >= bRange
        ? 'r'
        : gRange >= bRange
          ? 'g'
          : 'b'
  return { range, channel }
}

function splitBoxesByMedianCut(buckets: ColorBucket[], maxColors: number): ColorBucket[][] {
  const boxes: ColorBucket[][] = buckets.length > 0 ? [buckets] : []
  while (boxes.length < maxColors) {
    let bestBoxIndex = -1
    let bestRange = -1
    let bestChannel: 'r' | 'g' | 'b' | 'a' = 'r'
    for (let i = 0; i < boxes.length; i += 1) {
      const box = boxes[i]!
      if (box.length < 2) {
        continue
      }
      const { range, channel } = findBoxWidestChannel(box)
      if (range > bestRange) {
        bestRange = range
        bestBoxIndex = i
        bestChannel = channel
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
  return boxes
}

function buildQuantizedLut(
  buckets: readonly ColorBucket[],
  rgb: Uint8Array,
  fullAlpha: Uint8Array,
  offset: number,
  count: number
): Uint8Array {
  const lut = new Uint8Array(QUANT_HIST_SIZE)
  for (const entry of buckets) {
    const aNorm = entry.a / 255
    const er = entry.r * aNorm
    const eg = entry.g * aNorm
    const eb = entry.b * aNorm
    let bestIdx = offset
    let bestDist = Infinity
    for (let p = offset; p < count; p += 1) {
      const pa = fullAlpha[p]!
      const paNorm = pa / 255
      const dr = er - rgb[p * 3]! * paNorm
      const dg = eg - rgb[p * 3 + 1]! * paNorm
      const db = eb - rgb[p * 3 + 2]! * paNorm
      const da = entry.a - pa
      const dist = dr * dr + dg * dg + db * db + da * da
      if (dist < bestDist) {
        bestDist = dist
        bestIdx = p
      }
    }
    lut[entry.idx] = bestIdx
  }
  return lut
}

/** Builds a shared <= `maxEntries`-color 4D RGBA median-cut palette preserving translucency via `tRNS`. */
export function buildQuantizedPalette(
  frames: readonly ApngFrameInput[],
  maxEntries = 256
): {
  palette: ApngPalette
  hasTransparent: boolean
  lut: Uint8Array
} {
  const hist = new Uint32Array(QUANT_HIST_SIZE)
  const sumR = new Float64Array(QUANT_HIST_SIZE)
  const sumG = new Float64Array(QUANT_HIST_SIZE)
  const sumB = new Float64Array(QUANT_HIST_SIZE)
  const sumA = new Float64Array(QUANT_HIST_SIZE)
  let hasTransparent = false

  for (const frame of frames) {
    const rgba = frame.rgba
    for (let i = 0; i < rgba.byteLength; i += 4) {
      const a = rgba[i + 3]!
      if (a === 0) {
        hasTransparent = true
        continue
      }
      const r = rgba[i]!
      const g = rgba[i + 1]!
      const b = rgba[i + 2]!
      const idx = ((r >> 4) << 12) | ((g >> 4) << 8) | ((b >> 4) << 4) | (a >> 4)
      hist[idx]! += 1
      sumR[idx]! += r
      sumG[idx]! += g
      sumB[idx]! += b
      sumA[idx]! += a
    }
  }

  const buckets: ColorBucket[] = []
  for (let i = 0; i < QUANT_HIST_SIZE; i += 1) {
    const count = hist[i]!
    if (count > 0) {
      buckets.push({
        idx: i,
        r: sumR[i]! / count,
        g: sumG[i]! / count,
        b: sumB[i]! / count,
        a: sumA[i]! / count,
        count
      })
    }
  }

  const clampedEntries = Math.max(2, Math.min(256, maxEntries))
  const maxColors = hasTransparent ? clampedEntries - 1 : clampedEntries
  const boxes = splitBoxesByMedianCut(buckets, maxColors)

  const paletteColors: [number, number, number, number][] = boxes.map((box) => {
    let total = 0
    let r = 0
    let g = 0
    let b = 0
    let a = 0
    for (const entry of box) {
      total += entry.count
      r += entry.r * entry.count
      g += entry.g * entry.count
      b += entry.b * entry.count
      a += entry.a * entry.count
    }
    return [
      Math.round(r / total),
      Math.round(g / total),
      Math.round(b / total),
      Math.max(1, Math.min(255, Math.round(a / total)))
    ]
  })
  // Group translucent entries near the start so trailing opaque entries can be omitted from tRNS.
  paletteColors.sort((left, right) => left[3] - right[3])

  const offset = hasTransparent ? 1 : 0
  const count = Math.max(1, offset + paletteColors.length)
  const rgb = new Uint8Array(count * 3)
  const fullAlpha = new Uint8Array(count).fill(255)
  if (hasTransparent) {
    fullAlpha[0] = 0
  }
  for (let i = 0; i < paletteColors.length; i += 1) {
    const [r, g, b, a] = paletteColors[i]!
    const slot = (offset + i) * 3
    rgb[slot] = r
    rgb[slot + 1] = g
    rgb[slot + 2] = b
    fullAlpha[offset + i] = a
  }

  let lastTranslucent = -1
  for (let i = count - 1; i >= 0; i -= 1) {
    if (fullAlpha[i]! < 255) {
      lastTranslucent = i
      break
    }
  }
  const alpha = lastTranslucent >= 0 ? fullAlpha.subarray(0, lastTranslucent + 1) : null
  const lut = buildQuantizedLut(buckets, rgb, fullAlpha, offset, count)

  return {
    palette: { rgb, alpha, count },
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
      const a = rgba[i + 3]!
      if (hasTransparent && a === 0) {
        out[dst++] = 0
      } else {
        const key =
          ((rgba[i]! >> 4) << 12) |
          ((rgba[i + 1]! >> 4) << 8) |
          ((rgba[i + 2]! >> 4) << 4) |
          (a >> 4)
        out[dst++] = lut[key]!
      }
    }
  }
  return out
}
