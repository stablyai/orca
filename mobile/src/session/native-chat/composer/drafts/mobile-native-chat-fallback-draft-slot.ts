import AsyncStorage from '@react-native-async-storage/async-storage'
import { PAGE_STORAGE_MAX_VALUE_CHARS } from '../../../../mobile-web-shell/page-storage/page-storage-keys'
import {
  decodeGzipJsonBytes,
  gzipJsonStringWithinCap
} from '../../../../device-store/device-store-value-codec'
import {
  parseSavedDrafts,
  type MobileNativeChatSavedDraft
} from './mobile-native-chat-saved-drafts'

// Valid JSON never starts with 'gz14:'; values over the 16k char cap pack gzip bytes at 14 bits/char in U+4E00..U+8DFF while smaller values stay plain JSON.
const LEGACY_COMPRESSED_PREFIX = 'gz14:'
const PACK14_BASE = 0x4e00
const PACK14_MASK = 0x3fff
const LEGACY_MAX_PACKED_BYTES = Math.floor((PAGE_STORAGE_MAX_VALUE_CHARS * 14) / 8)
const LEGACY_MAX_INFLATED_BYTES = 512 * 1024

function encodeBytes14(bytes: Uint8Array): string {
  const out: string[] = []
  let bits = 0
  let bitCount = 0
  for (let index = 0; index < bytes.length; index += 1) {
    bits = (bits << 8) | bytes[index]!
    bitCount += 8
    if (bitCount >= 14) {
      bitCount -= 14
      out.push(String.fromCharCode(PACK14_BASE + (bits >>> bitCount)))
      bits &= (1 << bitCount) - 1
    }
  }
  if (bitCount > 0) {
    out.push(String.fromCharCode(PACK14_BASE + ((bits << (14 - bitCount)) & PACK14_MASK)))
  }
  return out.join('')
}

function decodeBytes14(packed: string, byteLength: number): Uint8Array | null {
  if (!Number.isSafeInteger(byteLength) || byteLength < 0 || byteLength > LEGACY_MAX_PACKED_BYTES) {
    return null
  }
  if (packed.length !== Math.ceil((byteLength * 8) / 14)) {
    return null
  }
  const out = new Uint8Array(byteLength)
  let bits = 0
  let bitCount = 0
  let offset = 0
  for (let index = 0; index < packed.length; index += 1) {
    const chunk = packed.charCodeAt(index) - PACK14_BASE
    if (chunk < 0 || chunk > PACK14_MASK) {
      return null
    }
    bits = (bits << 14) | chunk
    bitCount += 14
    while (bitCount >= 8 && offset < byteLength) {
      bitCount -= 8
      out[offset] = (bits >>> bitCount) & 0xff
      bits &= (1 << bitCount) - 1
      offset += 1
    }
  }
  return offset === byteLength && bits === 0 ? out : null
}

export const encodeLegacySlot = (value: unknown): string | null => {
  if (value === null) {
    return null
  }
  const json = JSON.stringify(value)
  if (json.length <= PAGE_STORAGE_MAX_VALUE_CHARS) {
    return json
  }
  // Enforce the same inflated byte budget as the reader so a saved slot never vanishes on reopen.
  const gzipped = gzipJsonStringWithinCap(json, LEGACY_MAX_INFLATED_BYTES, 6)
  if (!gzipped) {
    return json
  }
  const compressed = `${LEGACY_COMPRESSED_PREFIX}${gzipped.length}:${encodeBytes14(gzipped)}`
  return compressed.length < json.length ? compressed : json
}

export async function readLegacySlot(
  key: string
): Promise<Map<string, MobileNativeChatSavedDraft>> {
  const raw = await AsyncStorage.getItem(key)
  if (!raw) {
    return new Map()
  }
  if (raw.startsWith(LEGACY_COMPRESSED_PREFIX)) {
    const sep = raw.indexOf(':', LEGACY_COMPRESSED_PREFIX.length)
    const lengthText = sep === -1 ? '' : raw.slice(LEGACY_COMPRESSED_PREFIX.length, sep)
    if (!/^\d{1,5}$/.test(lengthText)) {
      return new Map()
    }
    const bytes = decodeBytes14(raw.slice(sep + 1), Number(lengthText))
    return bytes
      ? parseSavedDrafts(decodeGzipJsonBytes(bytes, LEGACY_MAX_INFLATED_BYTES))
      : new Map()
  }
  try {
    return parseSavedDrafts(JSON.parse(raw))
  } catch {
    return new Map()
  }
}
