// Incremental zlib.createInflate scanline pipeline with O(row + tile) memory bounds.
import zlib from 'node:zlib'
import { computeContainThumbnailSize } from '../../shared/file-preview/raster-image-preview-limits'
import type { ParsedPngIhdr } from './oversized-png-header'
import {
  accumulatePngScanline,
  flushAccumulatedPngRow,
  unfilterPngScanline,
  type PngRowAccumulator
} from './oversized-png-scanline'

const INFLATE_CHUNK_BYTES = 16 * 1024

export type ActivePngDecoder = {
  ihdr: ParsedPngIhdr
  accumState: PngRowAccumulator
  inflate: zlib.Inflate
  failed: boolean
  ended: boolean
  srcY: number
}

export function createActivePngDecoder(
  ihdr: ParsedPngIhdr,
  palette: Uint8Array | null,
  trns: Uint8Array | null,
  maxWidth: number,
  maxHeight: number
): ActivePngDecoder | null {
  if (ihdr.interlace !== 0) {
    return null
  }
  if (ihdr.colorType === 3 && (!palette || palette.byteLength < 3)) {
    return null
  }
  const fitted = computeContainThumbnailSize(ihdr.width, ihdr.height, maxWidth, maxHeight) ?? {
    width: ihdr.width,
    height: ihdr.height
  }
  const bitsPerPixel = ihdr.bitDepth * ihdr.channels
  const bpp = Math.max(1, Math.ceil(bitsPerPixel / 8))
  const stride = Math.ceil((ihdr.width * bitsPerPixel) / 8)
  const maxExpectedDecompressed = ihdr.height * (1 + stride)
  let prevRow = new Uint8Array(stride)
  let currRow = new Uint8Array(stride)
  const xMap = new Uint16Array(ihdr.width)
  const xCounts = new Uint32Array(fitted.width)
  for (let x = 0; x < ihdr.width; x += 1) {
    const dx = Math.min(fitted.width - 1, Math.floor((x * fitted.width) / ihdr.width))
    xMap[x] = dx
    xCounts[dx]! += 1
  }
  const accumState: PngRowAccumulator = {
    ihdr,
    palette,
    trns,
    dstW: fitted.width,
    dstH: fitted.height,
    outRgba: new Uint8Array(fitted.width * fitted.height * 4),
    accum: new Uint32Array(fitted.width * 4),
    xMap,
    xCounts,
    currentDstY: 0,
    rowCount: 0
  }
  const inflate = zlib.createInflate({ chunkSize: INFLATE_CHUNK_BYTES })
  const active: ActivePngDecoder = {
    ihdr,
    accumState,
    inflate,
    failed: false,
    ended: false,
    srcY: 0
  }
  let needFilter = true
  let filterType = 0
  let rowPos = 0
  let totalDecompressed = 0

  inflate.on('data', (decompressed: Buffer) => {
    if (active.failed) {
      return
    }
    totalDecompressed += decompressed.byteLength
    if (totalDecompressed > maxExpectedDecompressed) {
      active.failed = true
      inflate.destroy()
      return
    }
    let off = 0
    const len = decompressed.byteLength
    while (off < len && active.srcY < ihdr.height) {
      if (needFilter) {
        filterType = decompressed[off]!
        off += 1
        needFilter = false
        rowPos = 0
      }
      const take = Math.min(stride - rowPos, len - off)
      if (take > 0) {
        currRow.set(decompressed.subarray(off, off + take), rowPos)
        rowPos += take
        off += take
      }
      if (rowPos === stride) {
        if (!unfilterPngScanline(filterType, currRow, prevRow, bpp, stride)) {
          active.failed = true
          inflate.destroy()
          return
        }
        const targetDstY = Math.min(
          accumState.dstH - 1,
          Math.floor((active.srcY * accumState.dstH) / ihdr.height)
        )
        if (targetDstY !== accumState.currentDstY && accumState.rowCount > 0) {
          flushAccumulatedPngRow(accumState, accumState.currentDstY)
          accumState.currentDstY = targetDstY
        }
        accumulatePngScanline(accumState, currRow)
        accumState.rowCount += 1
        active.srcY += 1
        const swapped = prevRow
        prevRow = currRow
        currRow = swapped
        needFilter = true
      }
    }
  })
  inflate.on('error', () => {
    active.failed = true
  })
  inflate.on('end', () => {
    active.ended = true
  })
  return active
}

export function waitForInflateDrain(inflate: zlib.Inflate): Promise<void> {
  return new Promise<void>((resolve) => {
    const done = (): void => {
      inflate.off('drain', done)
      inflate.off('error', done)
      inflate.off('close', done)
      resolve()
    }
    inflate.once('drain', done)
    inflate.once('error', done)
    inflate.once('close', done)
  })
}

export function waitForInflateEnd(inflate: zlib.Inflate): Promise<void> {
  return new Promise<void>((resolve) => {
    const done = (): void => {
      inflate.off('end', done)
      inflate.off('error', done)
      inflate.off('close', done)
      resolve()
    }
    inflate.once('end', done)
    inflate.once('error', done)
    inflate.once('close', done)
    inflate.end()
  })
}
