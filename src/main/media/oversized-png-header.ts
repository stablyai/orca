import type { FileHandle } from 'node:fs/promises'
import type { RasterImageDimensions } from '../../shared/file-preview/raster-image-dimensions'
import { isOversizedRasterThumbnailDimensions } from '../../shared/file-preview/raster-image-preview-limits'

export const PNG_HEADER_PROBE_BYTES = 29

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] as const

export type ParsedPngIhdr = RasterImageDimensions & {
  bitDepth: number
  colorType: number
  channels: number
  interlace: number
}

export function pngColorTypeChannels(colorType: number, bitDepth: number): number | null {
  switch (colorType) {
    case 0:
      return bitDepth === 1 || bitDepth === 2 || bitDepth === 4 || bitDepth === 8 || bitDepth === 16
        ? 1
        : null
    case 2:
      return bitDepth === 8 || bitDepth === 16 ? 3 : null
    case 3:
      return bitDepth === 1 || bitDepth === 2 || bitDepth === 4 || bitDepth === 8 ? 1 : null
    case 4:
      return bitDepth === 8 || bitDepth === 16 ? 2 : null
    case 6:
      return bitDepth === 8 || bitDepth === 16 ? 4 : null
    default:
      return null
  }
}

export function hasPngSignature(bytes: Uint8Array): boolean {
  if (bytes.byteLength < PNG_SIGNATURE.length) {
    return false
  }
  for (let i = 0; i < PNG_SIGNATURE.length; i += 1) {
    if (bytes[i] !== PNG_SIGNATURE[i]) {
      return false
    }
  }
  return true
}

/** Parses an IHDR payload (13 bytes) and rejects unsupported compression/filter/color modes. */
export function parsePngIhdrPayload(payload: Uint8Array): ParsedPngIhdr | null {
  if (payload.byteLength < 13) {
    return null
  }
  const view = new DataView(payload.buffer, payload.byteOffset, payload.byteLength)
  const width = view.getUint32(0, false)
  const height = view.getUint32(4, false)
  const bitDepth = payload[8]!
  const colorType = payload[9]!
  const compression = payload[10]!
  const filter = payload[11]!
  const interlace = payload[12]!
  if (width === 0 || height === 0 || compression !== 0 || filter !== 0) {
    return null
  }
  const channels = pngColorTypeChannels(colorType, bitDepth)
  if (channels === null) {
    return null
  }
  return { width, height, bitDepth, colorType, channels, interlace }
}

/** Fast probe on the first 29 bytes: returns IHDR only for non-interlaced PNGs over 32 MiPx and within the thumbnail hard cap. */
export function probeOversizedStaticPngHeader(prefix: Uint8Array): ParsedPngIhdr | null {
  if (prefix.byteLength < PNG_HEADER_PROBE_BYTES || !hasPngSignature(prefix)) {
    return null
  }
  const view = new DataView(prefix.buffer, prefix.byteOffset, prefix.byteLength)
  // Chunk 0 must be 13-byte IHDR.
  if (
    view.getUint32(8, false) !== 13 ||
    prefix[12] !== 0x49 ||
    prefix[13] !== 0x48 ||
    prefix[14] !== 0x44 ||
    prefix[15] !== 0x52
  ) {
    return null
  }
  const ihdr = parsePngIhdrPayload(prefix.subarray(16, 29))
  if (!ihdr || ihdr.interlace !== 0 || !isOversizedRasterThumbnailDimensions(ihdr)) {
    return null
  }
  return ihdr
}

/** Reads the first 29 bytes from an already-opened handle without advancing or closing it. */
export async function readOversizedPngHeaderFromHandle(
  handle: FileHandle,
  fileSize: number,
  maxFileBytes: number
): Promise<ParsedPngIhdr | null> {
  if (fileSize < PNG_HEADER_PROBE_BYTES || fileSize > maxFileBytes) {
    return null
  }
  const buffer = Buffer.allocUnsafe(PNG_HEADER_PROBE_BYTES)
  const { bytesRead } = await handle.read(buffer, 0, PNG_HEADER_PROBE_BYTES, 0)
  return bytesRead === PNG_HEADER_PROBE_BYTES ? probeOversizedStaticPngHeader(buffer) : null
}
