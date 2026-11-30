import { Buffer } from 'buffer'
import type { BrowserScreencastFrame } from './browser-screencast-protocol'

/** Native: the socket handed the page bytes, so the data URI's base64 is encoded here. */
export function createBrowserFrameDataUri(frame: BrowserScreencastFrame): string {
  if ('url' in frame) {
    return frame.url
  }
  const base64 = 'b64' in frame ? frame.b64 : Buffer.from(frame.image).toString('base64')
  return `data:image/${frame.format};base64,${base64}`
}
