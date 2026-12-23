import type { BrowserScreencastFrame } from './browser-screencast-protocol'
import { encodeBase64Bytes } from '../../transport/encryption/base64-byte-codec'
import { pairedE2EENativeCodec } from '../../transport/encryption/paired-e2ee-native-codec'

/** Native: the socket handed the page bytes; encode via native libsodium JSI when available instead of JS Buffer polyfill. */
export function createBrowserFrameDataUri(frame: BrowserScreencastFrame): string {
  const b64 =
    frame.b64 ??
    pairedE2EENativeCodec()?.encodeBase64(frame.image) ??
    encodeBase64Bytes(frame.image)
  return `data:image/${frame.format};base64,${b64}`
}
