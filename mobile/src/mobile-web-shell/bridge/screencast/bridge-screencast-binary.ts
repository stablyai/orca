import {
  BrowserScreencastOpcode,
  type BrowserScreencastFrame
} from '../../../browser/screencast/browser-screencast-protocol'
import type { BridgeHostMessage } from '../protocol/bridge-envelope'

// Decode only base64 image bytes; format/frameSeq/metadata already cross in JSON, so no socket wire header needs parsing.
export type BridgeBinaryEvent = Extract<
  Extract<BridgeHostMessage, { type: 'event' }>,
  { binary: unknown }
>['binary']

export function decodeBridgeScreencastFrame(
  event: BridgeBinaryEvent
): BrowserScreencastFrame | null {
  const b64 = event.b64
  if (!isPlausibleBase64(b64)) {
    return null
  }
  // WebView consumers paint directly from frame.b64; decode image bytes lazily only if a caller actually reads .image.
  let decodedImage: Uint8Array | null = null
  const frame: BrowserScreencastFrame = {
    opcode: BrowserScreencastOpcode.Frame,
    // Use screencast frameSeq; bridge seq belongs to acknowledgement/backpressure and would renumber reported images.
    seq: event.frameSeq,
    format: event.format,
    metadata: event.metadata,
    get image(): Uint8Array {
      if (decodedImage === null) {
        decodedImage = decodeBase64(b64) ?? new Uint8Array(0)
      }
      return decodedImage
    },
    // Retain received base64 for data URIs instead of re-encoding the decoded image.
    b64
  }
  return frame
}

function isPlausibleBase64(value: string): boolean {
  const len = value.length
  if ((len & 3) !== 0) {
    return false
  }
  if (len === 0) {
    return true
  }
  // Reject obvious non-base64 inputs cheaply without scanning or decoding the full 333 KB frame.
  const first = value.charCodeAt(0)
  const last = value.charCodeAt(len - 1)
  return isBase64OrPadChar(first) && isBase64OrPadChar(last)
}

function isBase64OrPadChar(code: number): boolean {
  return (
    (code >= 65 && code <= 90) ||
    (code >= 97 && code <= 122) ||
    (code >= 48 && code <= 57) ||
    code === 43 ||
    code === 47 ||
    code === 61
  )
}

// Use atob like existing mobile E2EE paths; Metro supplies no Buffer.
function decodeBase64(value: string): Uint8Array | null {
  let binary: string
  try {
    binary = atob(value)
  } catch {
    return null
  }
  const bytes = new Uint8Array(binary.length)
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index)
  }
  return bytes
}
