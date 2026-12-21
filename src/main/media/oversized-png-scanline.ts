// PNG scanline unfiltering, color-type unpacking, area-average row accumulation, and PNG encoding.
import zlib from 'node:zlib'
import type { ParsedPngIhdr } from './oversized-png-header'

const PNG_SIGNATURE_BYTES = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

const CRC_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let n = 0; n < 256; n += 1) {
    let c = n
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    }
    table[n] = c >>> 0
  }
  return table
})()

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff
  for (let i = 0; i < bytes.byteLength; i += 1) {
    c = CRC_TABLE[(c ^ bytes[i]!) & 0xff]! ^ (c >>> 8)
  }
  return (c ^ 0xffffffff) >>> 0
}

function encodePngChunk(type: string, data: Uint8Array): Buffer {
  const out = Buffer.allocUnsafe(12 + data.byteLength)
  out.writeUInt32BE(data.byteLength, 0)
  out.write(type, 4, 4, 'ascii')
  out.set(data, 8)
  out.writeUInt32BE(crc32(out.subarray(4, 8 + data.byteLength)), 8 + data.byteLength)
  return out
}

export function encodeRgbaPng(rgba: Uint8Array, width: number, height: number): Uint8Array {
  const stride = width * 4
  const raw = Buffer.allocUnsafe(height * (1 + stride))
  // PNG Sub filter (type 1) compresses UI thumbnails 2-3x tighter than unfiltered rows.
  for (let y = 0; y < height; y += 1) {
    const srcOff = y * stride
    const dstOff = y * (1 + stride)
    raw[dstOff] = 1
    for (let i = 0; i < 4 && i < stride; i += 1) {
      raw[dstOff + 1 + i] = rgba[srcOff + i]!
    }
    for (let i = 4; i < stride; i += 1) {
      raw[dstOff + 1 + i] = (rgba[srcOff + i]! - rgba[srcOff + i - 4]!) & 0xff
    }
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0)
  ihdr.writeUInt32BE(height, 4)
  ihdr[8] = 8
  ihdr[9] = 6
  const idat = zlib.deflateSync(raw, { level: 6 })
  const full = Buffer.concat([
    PNG_SIGNATURE_BYTES,
    encodePngChunk('IHDR', ihdr),
    encodePngChunk('IDAT', idat),
    encodePngChunk('IEND', Buffer.alloc(0))
  ])
  const standalone = new Uint8Array(full.byteLength)
  standalone.set(full)
  return standalone
}

function paethPredictor(a: number, b: number, c: number): number {
  const p = a + b - c
  const pa = Math.abs(p - a)
  const pb = Math.abs(p - b)
  const pc = Math.abs(p - c)
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c
}

export function unfilterPngScanline(
  filterType: number,
  curr: Uint8Array,
  prev: Uint8Array,
  bpp: number,
  stride: number
): boolean {
  if (filterType === 0) {
    return true
  }
  if (filterType === 1) {
    for (let i = bpp; i < stride; i += 1) {
      curr[i] = (curr[i]! + curr[i - bpp]!) & 0xff
    }
    return true
  }
  if (filterType === 2) {
    for (let i = 0; i < stride; i += 1) {
      curr[i] = (curr[i]! + prev[i]!) & 0xff
    }
    return true
  }
  if (filterType === 3) {
    for (let i = 0; i < bpp; i += 1) {
      curr[i] = (curr[i]! + (prev[i]! >>> 1)) & 0xff
    }
    for (let i = bpp; i < stride; i += 1) {
      curr[i] = (curr[i]! + ((curr[i - bpp]! + prev[i]!) >>> 1)) & 0xff
    }
    return true
  }
  if (filterType === 4) {
    for (let i = 0; i < bpp; i += 1) {
      curr[i] = (curr[i]! + prev[i]!) & 0xff
    }
    for (let i = bpp; i < stride; i += 1) {
      curr[i] = (curr[i]! + paethPredictor(curr[i - bpp]!, prev[i]!, prev[i - bpp]!)) & 0xff
    }
    return true
  }
  return false
}

function readSubByteSample(row: Uint8Array, x: number, bitDepth: number): number {
  if (bitDepth === 8) {
    return row[x]!
  }
  if (bitDepth === 4) {
    const byte = row[x >>> 1]!
    return (x & 1) === 0 ? byte >>> 4 : byte & 0x0f
  }
  if (bitDepth === 2) {
    const byte = row[x >>> 2]!
    return (byte >>> (6 - ((x & 3) << 1))) & 0x03
  }
  const byte = row[x >>> 3]!
  return (byte >>> (7 - (x & 7))) & 0x01
}

function scaleLowBitGray(sample: number, bitDepth: number): number {
  return bitDepth === 1 ? sample * 255 : bitDepth === 2 ? sample * 85 : sample * 17
}

export type PngRowAccumulator = {
  ihdr: ParsedPngIhdr
  palette: Uint8Array | null
  trns: Uint8Array | null
  dstW: number
  dstH: number
  outRgba: Uint8Array
  accum: Uint32Array
  xMap: Uint16Array
  xCounts: Uint32Array
  currentDstY: number
  rowCount: number
}

export function flushAccumulatedPngRow(state: PngRowAccumulator, dstY: number): void {
  const { dstW, outRgba, accum, xCounts, rowCount } = state
  if (rowCount === 0) {
    return
  }
  const dstOff = dstY * dstW * 4
  for (let dx = 0; dx < dstW; dx += 1) {
    const count = xCounts[dx]! * rowCount
    if (count > 0) {
      const aOff = dx * 4
      outRgba[dstOff + aOff] = (accum[aOff]! / count + 0.5) | 0
      outRgba[dstOff + aOff + 1] = (accum[aOff + 1]! / count + 0.5) | 0
      outRgba[dstOff + aOff + 2] = (accum[aOff + 2]! / count + 0.5) | 0
      outRgba[dstOff + aOff + 3] = (accum[aOff + 3]! / count + 0.5) | 0
    }
  }
  accum.fill(0)
  state.rowCount = 0
}

export function accumulatePngScanline(state: PngRowAccumulator, row: Uint8Array): void {
  const { ihdr, palette, trns, accum, xMap } = state
  const { width, bitDepth, colorType } = ihdr
  if (colorType === 6 && bitDepth === 8) {
    for (let x = 0; x < width; x += 1) {
      const aOff = xMap[x]! * 4
      const sOff = x * 4
      accum[aOff]! += row[sOff]!
      accum[aOff + 1]! += row[sOff + 1]!
      accum[aOff + 2]! += row[sOff + 2]!
      accum[aOff + 3]! += row[sOff + 3]!
    }
    return
  }
  if (colorType === 2 && bitDepth === 8) {
    const hasKey = trns !== null && trns.byteLength >= 6
    const kr = hasKey ? (trns[0]! << 8) | trns[1]! : -1
    const kg = hasKey ? (trns[2]! << 8) | trns[3]! : -1
    const kb = hasKey ? (trns[4]! << 8) | trns[5]! : -1
    for (let x = 0; x < width; x += 1) {
      const aOff = xMap[x]! * 4
      const sOff = x * 3
      const r = row[sOff]!
      const g = row[sOff + 1]!
      const b = row[sOff + 2]!
      accum[aOff]! += r
      accum[aOff + 1]! += g
      accum[aOff + 2]! += b
      accum[aOff + 3]! += hasKey && r === kr && g === kg && b === kb ? 0 : 255
    }
    return
  }
  if (colorType === 3 && palette) {
    const paletteEntries = Math.floor(palette.byteLength / 3)
    for (let x = 0; x < width; x += 1) {
      const idx = readSubByteSample(row, x, bitDepth)
      if (idx >= paletteEntries) {
        continue
      }
      const aOff = xMap[x]! * 4
      const pOff = idx * 3
      accum[aOff]! += palette[pOff]!
      accum[aOff + 1]! += palette[pOff + 1]!
      accum[aOff + 2]! += palette[pOff + 2]!
      accum[aOff + 3]! += trns && idx < trns.byteLength ? trns[idx]! : 255
    }
    return
  }
  if (colorType === 0) {
    const hasKey = trns !== null && trns.byteLength >= 2
    const key = hasKey ? (trns[0]! << 8) | trns[1]! : -1
    for (let x = 0; x < width; x += 1) {
      const aOff = xMap[x]! * 4
      let rawSample: number
      let gray: number
      if (bitDepth === 16) {
        rawSample = (row[x * 2]! << 8) | row[x * 2 + 1]!
        gray = row[x * 2]!
      } else {
        rawSample = readSubByteSample(row, x, bitDepth)
        gray = bitDepth === 8 ? rawSample : scaleLowBitGray(rawSample, bitDepth)
      }
      accum[aOff]! += gray
      accum[aOff + 1]! += gray
      accum[aOff + 2]! += gray
      accum[aOff + 3]! += hasKey && rawSample === key ? 0 : 255
    }
    return
  }
  if (colorType === 4) {
    const step = bitDepth === 16 ? 4 : 2
    const alphaShift = bitDepth === 16 ? 2 : 1
    for (let x = 0; x < width; x += 1) {
      const aOff = xMap[x]! * 4
      const sOff = x * step
      const gray = row[sOff]!
      accum[aOff]! += gray
      accum[aOff + 1]! += gray
      accum[aOff + 2]! += gray
      accum[aOff + 3]! += row[sOff + alphaShift]!
    }
    return
  }
  if (colorType === 2 && bitDepth === 16) {
    const hasKey = trns !== null && trns.byteLength >= 6
    const kr = hasKey ? (trns[0]! << 8) | trns[1]! : -1
    const kg = hasKey ? (trns[2]! << 8) | trns[3]! : -1
    const kb = hasKey ? (trns[4]! << 8) | trns[5]! : -1
    for (let x = 0; x < width; x += 1) {
      const aOff = xMap[x]! * 4
      const sOff = x * 6
      const r16 = (row[sOff]! << 8) | row[sOff + 1]!
      const g16 = (row[sOff + 2]! << 8) | row[sOff + 3]!
      const b16 = (row[sOff + 4]! << 8) | row[sOff + 5]!
      accum[aOff]! += row[sOff]!
      accum[aOff + 1]! += row[sOff + 2]!
      accum[aOff + 2]! += row[sOff + 4]!
      accum[aOff + 3]! += hasKey && r16 === kr && g16 === kg && b16 === kb ? 0 : 255
    }
    return
  }
  if (colorType === 6 && bitDepth === 16) {
    for (let x = 0; x < width; x += 1) {
      const aOff = xMap[x]! * 4
      const sOff = x * 8
      accum[aOff]! += row[sOff]!
      accum[aOff + 1]! += row[sOff + 2]!
      accum[aOff + 2]! += row[sOff + 4]!
      accum[aOff + 3]! += row[sOff + 6]!
    }
  }
}
