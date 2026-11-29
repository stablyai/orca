import type { BrowserScreencastFrame } from './browser-screencast-protocol'
import { encodeBase64Bytes } from '../../transport/encryption/base64-byte-codec'

export function createBrowserFrameDataUri(frame: BrowserScreencastFrame): string {
  if ('url' in frame) {
    return frame.url
  }
  const base64 = 'b64' in frame ? frame.b64 : encodeBase64Bytes(frame.image)
  return `data:image/${frame.format};base64,${base64}`
}
