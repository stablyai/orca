// Bounded asynchronous PNG image-data validation for bot preset avatars.
// Decodes concatenated IDAT chunks off the main thread and verifies exact scanline dimensions & filter bytes.
import { inflate } from 'node:zlib'
import { promisify } from 'node:util'
import {
  validatePresetAvatarPng,
  type ValidatedPresetAvatarPng
} from '#shared/bots/bot-trusted-app'

const inflateAsync = promisify(inflate)

const ADAM7_X_START = [0, 4, 0, 2, 0, 1, 0] as const
const ADAM7_X_STEP = [8, 8, 4, 4, 2, 2, 1] as const
const ADAM7_Y_START = [0, 0, 4, 0, 2, 0, 1] as const
const ADAM7_Y_STEP = [8, 8, 8, 4, 4, 2, 2] as const

function channelsForColorType(colorType: number): number {
  switch (colorType) {
    case 0:
    case 3:
      return 1
    case 2:
      return 3
    case 4:
      return 2
    case 6:
      return 4
    default:
      return 0
  }
}

function expectedScanlineBytes(info: ValidatedPresetAvatarPng): number {
  const bpp = channelsForColorType(info.colorType) * info.bitDepth
  if (info.interlace === 0) {
    return info.height * (1 + Math.ceil((info.width * bpp) / 8))
  }
  let total = 0
  for (let pass = 0; pass < 7; pass += 1) {
    const pw = Math.ceil((info.width - ADAM7_X_START[pass]!) / ADAM7_X_STEP[pass]!)
    const ph = Math.ceil((info.height - ADAM7_Y_START[pass]!) / ADAM7_Y_STEP[pass]!)
    if (pw > 0 && ph > 0) {
      total += ph * (1 + Math.ceil((pw * bpp) / 8))
    }
  }
  return total
}

function validateScanlineFilterBytes(raw: Buffer, info: ValidatedPresetAvatarPng): boolean {
  const bpp = channelsForColorType(info.colorType) * info.bitDepth
  if (info.interlace === 0) {
    const stride = 1 + Math.ceil((info.width * bpp) / 8)
    for (let y = 0; y < info.height; y += 1) {
      if (raw[y * stride]! > 4) {
        return false
      }
    }
    return true
  }
  let offset = 0
  for (let pass = 0; pass < 7; pass += 1) {
    const pw = Math.ceil((info.width - ADAM7_X_START[pass]!) / ADAM7_X_STEP[pass]!)
    const ph = Math.ceil((info.height - ADAM7_Y_START[pass]!) / ADAM7_Y_STEP[pass]!)
    if (pw <= 0 || ph <= 0) {
      continue
    }
    const stride = 1 + Math.ceil((pw * bpp) / 8)
    for (let y = 0; y < ph; y += 1) {
      if (raw[offset + y * stride]! > 4) {
        return false
      }
    }
    offset += ph * stride
  }
  return offset === raw.byteLength
}

function extractIdatPayload(bytes: Uint8Array): Buffer {
  const chunks: Uint8Array[] = []
  let offset = 8
  while (offset + 12 <= bytes.byteLength) {
    const length =
      (((bytes[offset]! << 24) >>> 0) |
        (bytes[offset + 1]! << 16) |
        (bytes[offset + 2]! << 8) |
        bytes[offset + 3]!) >>>
      0
    const type = String.fromCharCode(
      bytes[offset + 4]!,
      bytes[offset + 5]!,
      bytes[offset + 6]!,
      bytes[offset + 7]!
    )
    const dataStart = offset + 8
    const dataEnd = dataStart + length
    if (type === 'IDAT' && length > 0) {
      chunks.push(bytes.subarray(dataStart, dataEnd))
    }
    offset = dataEnd + 4
    if (type === 'IEND') {
      break
    }
  }
  return Buffer.concat(chunks)
}

/** Validates PNG structure, CRCs, and bounded IDAT decompression against IHDR dimensions. */
export async function validateDecodablePresetAvatarPng(
  bytes: Uint8Array
): Promise<ValidatedPresetAvatarPng | null> {
  const info = validatePresetAvatarPng(bytes)
  if (!info) {
    return null
  }
  const expectedBytes = expectedScanlineBytes(info)
  if (expectedBytes <= 0 || expectedBytes > 64 * 1024 * 1024) {
    return null
  }
  const idat = extractIdatPayload(bytes)
  if (idat.byteLength === 0) {
    return null
  }
  let raw: Buffer
  try {
    raw = await inflateAsync(idat, { maxOutputLength: expectedBytes })
  } catch {
    return null
  }
  if (raw.byteLength !== expectedBytes || !validateScanlineFilterBytes(raw, info)) {
    return null
  }
  return info
}
