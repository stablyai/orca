import { gunzipSync, gzipSync, strFromU8, strToU8, type GzipOptions } from 'fflate'
import { encodeBase64Bytes } from '../transport/encryption/base64-byte-codec'
import { decodeBase64Bytes } from '#shared/text/base64-bytes'
import { pairedE2EENativeCodec } from '../transport/encryption/paired-e2ee-native-codec'

// Encoded length (base64 of gzipped JSON), about 3-5 MB of JSON; writers trim or skip larger values.
// Lives here, not in the store module, so a page can check it without importing the store.
export const DEVICE_STORE_MAX_VALUE_LENGTH = 512 * 1024
// Upper bound on inflated JSON bytes decoded from one stored entry (~8 MiB).
const DEVICE_STORE_MAX_INFLATED_BYTES = 8 * 1024 * 1024

function gzipJsonString(json: string, level: GzipOptions['level'] = 1): Uint8Array {
  return gzipSync(strToU8(json), { level })
}

export function gzipJsonStringWithinCap(
  json: string,
  maxInflatedBytes: number,
  level: GzipOptions['level'] = 1
): Uint8Array | null {
  const bytes = strToU8(json)
  return bytes.byteLength > maxInflatedBytes ? null : gzipSync(bytes, { level })
}

// Store values are base64(gzip(JSON)) in both tables: the store seals the bytes the base64 names.
export function encodeDeviceStoreValue(value: unknown, level: GzipOptions['level'] = 1): string {
  // Level 1 gzip cuts synchronous Hermes encode time by 2-3x while keeping nearly identical storage size.
  const gzipped = gzipJsonString(JSON.stringify(value), level)
  return pairedE2EENativeCodec()?.encodeBase64(gzipped) ?? encodeBase64Bytes(gzipped)
}

// Size native gunzip buffers from the 4-byte little-endian gzip ISIZE trailer instead of allocating 8 MiB per read.
function readGzipIsize(bytes: Uint8Array): number | null {
  if (bytes.byteLength < 18) {
    return null
  }
  const n = bytes.byteLength
  const isize =
    (bytes[n - 4]! | (bytes[n - 3]! << 8) | (bytes[n - 2]! << 16) | (bytes[n - 1]! << 24)) >>> 0
  return isize > 0 && isize < DEVICE_STORE_MAX_INFLATED_BYTES ? isize : null
}

/** Undefined when the gzipped JSON fails to inflate or parse; such a value is never shown. */
export function decodeGzipJsonBytes(bytes: Uint8Array, maxInflatedBytes?: number): unknown {
  try {
    const native = pairedE2EENativeCodec()
    const isize = readGzipIsize(bytes)
    let output: Uint8Array | null = null
    if (isize !== null && (maxInflatedBytes === undefined || isize <= maxInflatedBytes)) {
      const candidate = native
        ? native.gunzip(bytes, isize + 1)
        : gunzipSync(bytes, { out: new Uint8Array(isize + 1) })
      if (candidate.byteLength <= isize) {
        output = candidate
      }
    }
    if (output === null) {
      if (maxInflatedBytes !== undefined) {
        const candidate = native
          ? native.gunzip(bytes, maxInflatedBytes + 1)
          : gunzipSync(bytes, { out: new Uint8Array(maxInflatedBytes + 1) })
        if (candidate.byteLength > maxInflatedBytes) {
          return undefined
        }
        output = candidate
      } else {
        // Fall back to unbounded inflate when ISIZE exceeds the fast-path cap or under-reports actual length.
        output = gunzipSync(bytes)
      }
    }
    const json = native?.decodeUtf8(output) ?? strFromU8(output)
    return JSON.parse(json)
  } catch {
    return undefined
  }
}

/** Undefined when the value fails to decode or parse; such a value is never shown. */
export function decodeDeviceStoreValue(raw: string): unknown {
  try {
    const native = pairedE2EENativeCodec()
    const bytes = native ? native.decodeBase64(raw) : decodeBase64Bytes(raw)
    if (!bytes) {
      return undefined
    }
    return decodeGzipJsonBytes(bytes)
  } catch {
    return undefined
  }
}
