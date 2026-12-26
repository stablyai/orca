import { BRIDGE_MEDIA_READ_MAX_BYTES, type BridgeMediaItem } from './bridge-media-verbs'
import type { NativeVerbs } from './use-native-verbs'
import { encodeBase64Bytes } from '../../../transport/encryption/base64-byte-codec'
import { MobileImageBase64Accumulator } from '../../../files/attachments/mobile-image-base64-accumulator'

// Share chunked media reads across picker and clipboard; 18 MiB raw images exceed the 8 MiB reply ceiling and must stay behind handles until read.

function decodeBase64(value: string): Uint8Array {
  if (
    value.length % 4 === 0 &&
    'fromBase64' in Uint8Array &&
    typeof Uint8Array.fromBase64 === 'function'
  ) {
    try {
      return Uint8Array.fromBase64(value)
    } catch {
      // Keep atob's error for malformed bridge replies.
    }
  }
  const binary = atob(value)
  const bytes = new Uint8Array(binary.length)
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index)
  }
  return bytes
}

/** Decoded bytes of a staged item in the shell's own read size; checks the total against the declared length. */
export async function* readStagedMediaBytes(
  verbs: NativeVerbs,
  item: BridgeMediaItem
): AsyncGenerator<Uint8Array> {
  let offset = 0
  for (;;) {
    // Even empty items need one read to learn eof; the schema refuses zero-length requests.
    const length = Math.max(1, Math.min(BRIDGE_MEDIA_READ_MAX_BYTES, item.byteLength - offset))
    const chunk = await verbs.readMedia(item.handle, offset, length)
    const bytes = decodeBase64(chunk.base64)
    offset += bytes.byteLength
    if (offset > item.byteLength) {
      throw new Error(
        `the shell answered more than the ${item.byteLength} bytes it declared for ${item.handle}`
      )
    }
    yield bytes
    if (chunk.eof) {
      break
    }
    if (bytes.byteLength === 0) {
      // No bytes without eof cannot progress; fail rather than loop forever.
      throw new Error(`the shell answered no bytes for ${item.handle} and did not report the end`)
    }
  }
  if (offset !== item.byteLength) {
    throw new Error(
      `the shell answered ${offset} bytes for an item it declared as ${item.byteLength}`
    )
  }
}

// Join decoded bytes, then encode once; concatenated base64 chunks can put padding inside the file.
export async function readStagedMediaItem(
  verbs: NativeVerbs,
  item: BridgeMediaItem
): Promise<string> {
  let first: Uint8Array | undefined
  let accumulator: MobileImageBase64Accumulator | undefined
  for await (const bytes of readStagedMediaBytes(verbs, item)) {
    if (!first && !accumulator) {
      // A one-read item encodes directly, skipping the accumulator's copy.
      first = bytes
      continue
    }
    accumulator ??= new MobileImageBase64Accumulator()
    if (first) {
      accumulator.append(first)
      first = undefined
    }
    accumulator.append(bytes)
  }
  return accumulator ? accumulator.finish() : encodeBase64Bytes(first ?? new Uint8Array(0))
}

// Keep finally cleanup quiet so it cannot replace the original read refusal.
export async function releaseStagedMedia(verbs: NativeVerbs, handle: string): Promise<void> {
  try {
    await verbs.releaseMedia(handle)
  } catch (error) {
    console.warn('[page] a staged media handle could not be released', { handle }, error)
  }
}

// Release every returned handle, even when multiple:false was requested; extra items otherwise consume the eight-handle cap until expiry.
export async function releaseAllStagedMedia(
  verbs: NativeVerbs,
  items: readonly BridgeMediaItem[]
): Promise<void> {
  for (const item of items) {
    await releaseStagedMedia(verbs, item.handle)
  }
}
