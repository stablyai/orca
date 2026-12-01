import { gunzipSync, gzipSync, strFromU8, strToU8 } from 'fflate'
import { decodeBase64Bytes, encodeBase64Bytes } from '../transport/encryption/base64-byte-codec'
import { pairedE2EENativeCodec } from '../transport/encryption/paired-e2ee-native-codec'

// Encoded length (base64 of gzipped JSON), about 3-5 MB of JSON; writers trim or skip larger values.
// Lives here, not in the store module, so a page can check it without importing the store.
export const DEVICE_STORE_MAX_VALUE_LENGTH = 512 * 1024
// Upper bound on inflated JSON bytes decoded from one stored entry (~8 MiB).
const DEVICE_STORE_MAX_INFLATED_BYTES = 8 * 1024 * 1024

// Store values are base64(gzip(JSON)) in both tables: the store seals the bytes the base64 names.
export function encodeDeviceStoreValue(value: unknown): string {
  // Level 1 gzip cuts synchronous Hermes encode time by 2-3x while keeping nearly identical storage size.
  const gzipped = gzipSync(strToU8(JSON.stringify(value)), { level: 1 })
  return pairedE2EENativeCodec()?.encodeBase64(gzipped) ?? encodeBase64Bytes(gzipped)
}

/** Undefined when the value fails to decode or parse; such a value is never shown. */
export function decodeDeviceStoreValue(raw: string): unknown {
  try {
    const native = pairedE2EENativeCodec()
    const bytes = native ? native.decodeBase64(raw) : decodeBase64Bytes(raw)
    if (!bytes) {
      return undefined
    }
    const inflated = native
      ? native.gunzip(bytes, DEVICE_STORE_MAX_INFLATED_BYTES)
      : gunzipSync(bytes)
    const json = native?.decodeUtf8(inflated) ?? strFromU8(inflated)
    return JSON.parse(json)
  } catch {
    return undefined
  }
}
