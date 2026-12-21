// Streaming scanline PNG decoder and area-average downscaler: keeps peak memory O(row + tile)
// instead of full-frame RGBA by feeding small IDAT slices through Node's zlib.createInflate.
import { open } from 'node:fs/promises'
import {
  isOversizedRasterThumbnailDimensions,
  OVERSIZED_RASTER_THUMBNAIL_MAX_EDGE_PX
} from '../../shared/file-preview/raster-image-preview-limits'
import { hasPngSignature, parsePngIhdrPayload, type ParsedPngIhdr } from './oversized-png-header'
import {
  createActivePngDecoder,
  waitForInflateDrain,
  waitForInflateEnd,
  type ActivePngDecoder
} from './oversized-png-inflate-stream'
import { encodeRgbaPng, flushAccumulatedPngRow } from './oversized-png-scanline'

const FILE_READ_SLICE_BYTES = 4 * 1024
const HEADER_CARRY_MAX_BYTES = 8
const MAX_ANCILLARY_CHUNK_BYTES = 1024

export type StreamDownscalePngResult = {
  width: number
  height: number
  sourceWidth: number
  sourceHeight: number
  bytes: Uint8Array
}

export type StreamDownscalePngOptions = {
  maxWidth?: number
  maxHeight?: number
  maxFileBytes?: number
  allowDimensions?: (ihdr: ParsedPngIhdr) => boolean
}

/** Streams a static non-interlaced PNG file scanline-by-scanline and returns a compact RGBA PNG thumbnail, or null if ineligible/invalid. */
export async function streamDownscaleOversizedPng(
  filePath: string,
  options: StreamDownscalePngOptions = {}
): Promise<StreamDownscalePngResult | null> {
  const maxWidth = options.maxWidth ?? OVERSIZED_RASTER_THUMBNAIL_MAX_EDGE_PX
  const maxHeight = options.maxHeight ?? OVERSIZED_RASTER_THUMBNAIL_MAX_EDGE_PX
  const maxFileBytes = options.maxFileBytes ?? 50 * 1024 * 1024
  const allowDimensions = options.allowDimensions ?? isOversizedRasterThumbnailDimensions

  const handle = await open(filePath, 'r')
  try {
    const stats = await handle.stat()
    if (!stats.isFile() || stats.size < 33 || stats.size > maxFileBytes) {
      return null
    }
    let state: 'sig' | 'hdr' | 'body' | 'done' = 'sig'
    let chunkLen = 0
    let chunkType = ''
    let chunkRem = 0
    let ancillaryBuf: Buffer | null = null
    let ancillaryPos = 0

    let ihdr: ParsedPngIhdr | null = null
    let palette: Uint8Array | null = null
    let trns: Uint8Array | null = null
    let decoder: ActivePngDecoder | null = null

    // Reuse one fixed buffer: at most 7 leftover header bytes shift to index 0 before the next read.
    const readBuf = Buffer.allocUnsafe(HEADER_CARRY_MAX_BYTES + FILE_READ_SLICE_BYTES)
    let carryLen = 0
    let fileOffset = 0
    outer: while (!decoder?.failed) {
      const { bytesRead } = await handle.read(readBuf, carryLen, FILE_READ_SLICE_BYTES, fileOffset)
      if (bytesRead === 0) {
        break
      }
      fileOffset += bytesRead
      const end = carryLen + bytesRead
      carryLen = 0
      let pos = 0
      while (pos < end && !decoder?.failed) {
        if (state === 'sig') {
          if (end - pos < 8) {
            carryLen = end - pos
            readBuf.copyWithin(0, pos, end)
            break
          }
          if (!hasPngSignature(readBuf.subarray(pos, pos + 8))) {
            return null
          }
          pos += 8
          state = 'hdr'
        } else if (state === 'hdr') {
          if (end - pos < 8) {
            carryLen = end - pos
            readBuf.copyWithin(0, pos, end)
            break
          }
          chunkLen = readBuf.readUInt32BE(pos)
          chunkType = readBuf.toString('ascii', pos + 4, pos + 8)
          pos += 8
          chunkRem = chunkLen + 4
          if (chunkType === 'acTL') {
            return null
          }
          if (
            (chunkType === 'IHDR' || chunkType === 'PLTE' || chunkType === 'tRNS') &&
            chunkLen <= MAX_ANCILLARY_CHUNK_BYTES
          ) {
            ancillaryBuf = Buffer.allocUnsafe(chunkLen)
            ancillaryPos = 0
          } else {
            ancillaryBuf = null
            ancillaryPos = 0
          }
          state = 'body'
        } else if (state === 'body') {
          if (chunkType === 'IDAT') {
            if (!decoder) {
              if (!ihdr || !allowDimensions(ihdr)) {
                return null
              }
              decoder = createActivePngDecoder(ihdr, palette, trns, maxWidth, maxHeight)
              if (!decoder) {
                return null
              }
            }
            const dataAvail = Math.max(0, chunkRem - 4)
            const take = Math.min(dataAvail, end - pos)
            if (take > 0) {
              const ok = decoder.inflate.write(Buffer.from(readBuf.subarray(pos, pos + take)))
              if (!ok && !decoder.failed) {
                await waitForInflateDrain(decoder.inflate)
              }
              pos += take
              chunkRem -= take
            }
            if (chunkRem <= 4) {
              const crcTake = Math.min(chunkRem, end - pos)
              pos += crcTake
              chunkRem -= crcTake
              if (chunkRem === 0) {
                state = 'hdr'
              }
            }
          } else if (chunkType === 'IEND') {
            state = 'done'
            break outer
          } else if (ancillaryBuf) {
            const dataAvail = Math.max(0, chunkRem - 4)
            const take = Math.min(dataAvail, end - pos)
            if (take > 0) {
              readBuf.copy(ancillaryBuf, ancillaryPos, pos, pos + take)
              ancillaryPos += take
              pos += take
              chunkRem -= take
            }
            if (chunkRem <= 4) {
              const crcTake = Math.min(chunkRem, end - pos)
              pos += crcTake
              chunkRem -= crcTake
              if (chunkRem === 0) {
                if (chunkType === 'IHDR') {
                  if (ihdr !== null || chunkLen !== 13) {
                    return null
                  }
                  ihdr = parsePngIhdrPayload(ancillaryBuf)
                  if (!ihdr || ihdr.interlace !== 0 || !allowDimensions(ihdr)) {
                    return null
                  }
                } else if (chunkType === 'PLTE') {
                  if (chunkLen === 0 || chunkLen % 3 !== 0 || chunkLen > 768) {
                    return null
                  }
                  palette = new Uint8Array(ancillaryBuf)
                } else if (chunkType === 'tRNS') {
                  trns = new Uint8Array(ancillaryBuf)
                }
                ancillaryBuf = null
                state = 'hdr'
              }
            }
          } else {
            if (chunkType === 'IHDR' || chunkType === 'PLTE') {
              return null
            }
            const skip = Math.min(chunkRem, end - pos)
            pos += skip
            chunkRem -= skip
            if (chunkRem === 0) {
              state = 'hdr'
            }
          }
        }
      }
    }

    if (!decoder || decoder.failed) {
      decoder?.inflate.destroy()
      return null
    }
    if (!decoder.ended) {
      await waitForInflateEnd(decoder.inflate)
    }
    if (decoder.failed || decoder.srcY < decoder.ihdr.height) {
      return null
    }
    flushAccumulatedPngRow(decoder.accumState, decoder.accumState.currentDstY)
    const bytes = encodeRgbaPng(
      decoder.accumState.outRgba,
      decoder.accumState.dstW,
      decoder.accumState.dstH
    )
    return {
      width: decoder.accumState.dstW,
      height: decoder.accumState.dstH,
      sourceWidth: decoder.ihdr.width,
      sourceHeight: decoder.ihdr.height,
      bytes
    }
  } finally {
    await handle.close()
  }
}
