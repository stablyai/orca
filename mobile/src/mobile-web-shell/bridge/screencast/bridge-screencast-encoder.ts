import type { BrowserScreencastByteFrame } from '../../../browser/screencast/browser-screencast-protocol'
import { utf8ByteLength } from '../protocol/bridge-caps'
import { BRIDGE_PROTOCOL_VERSION } from '../protocol/bridge-frame-fields'
import {
  SCREENCAST_FRAME_URL_PATTERN,
  SCREENCAST_FRAME_URL_PREFIX,
  type NativeScreencastFrames
} from './bridge-screencast-frame-url'
import type { BridgeBinaryEvent } from './bridge-screencast-binary'

export function prepareBridgeScreencastEvent(args: {
  id: string
  seq: number
  frame: BrowserScreencastByteFrame
  nativeFrames?: NativeScreencastFrames
  canCarry: (bytes: number) => boolean
}): { json: string } | { droppedBytes: number } {
  const { id, seq, frame, nativeFrames, canCarry } = args
  const serialize = (binary: BridgeBinaryEvent): string =>
    JSON.stringify({ v: BRIDGE_PROTOCOL_VERSION, type: 'event', id, seq, binary })
  const header = { format: frame.format, frameSeq: frame.seq, metadata: frame.metadata }
  if (nativeFrames) {
    const url = SCREENCAST_FRAME_URL_PREFIX + '00000000-0000-0000-0000-000000000000'
    if (canCarry(utf8ByteLength(serialize({ ...header, url })))) {
      try {
        const token = nativeFrames.store(id, seq, frame.format, frame.image)
        const frameUrl = SCREENCAST_FRAME_URL_PREFIX + token
        if (SCREENCAST_FRAME_URL_PATTERN.test(frameUrl)) {
          return { json: serialize({ ...header, url: frameUrl }) }
        }
      } catch {
        // A native bridge failure can still deliver frames that fit the Base64 envelope.
      }
    }
  }
  // Measure the exact base64 size before encoding a frame the bridge might have to drop.
  const bytes =
    utf8ByteLength(serialize({ ...header, b64: '' })) + Math.ceil(frame.image.byteLength / 3) * 4
  return canCarry(bytes)
    ? { json: serialize({ ...header, b64: encodeBase64(frame.image) }) }
    : { droppedBytes: bytes }
}

const BASE64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'

// Emit N/3 short strings and join once for engine-independent allocation cost; V8 benchmark wins for concatenation do not establish Hermes rope behavior.
function encodeBase64(bytes: Uint8Array): string {
  const groups: string[] = []
  let offset = 0
  for (; offset + 2 < bytes.length; offset += 3) {
    const triple = (bytes[offset]! << 16) | (bytes[offset + 1]! << 8) | bytes[offset + 2]!
    groups.push(
      BASE64_ALPHABET[(triple >> 18) & 63]! +
        BASE64_ALPHABET[(triple >> 12) & 63]! +
        BASE64_ALPHABET[(triple >> 6) & 63]! +
        BASE64_ALPHABET[triple & 63]!
    )
  }
  const remaining = bytes.length - offset
  if (remaining === 1) {
    const triple = bytes[offset]! << 16
    groups.push(
      `${BASE64_ALPHABET[(triple >> 18) & 63]!}${BASE64_ALPHABET[(triple >> 12) & 63]!}==`
    )
  } else if (remaining === 2) {
    const triple = (bytes[offset]! << 16) | (bytes[offset + 1]! << 8)
    groups.push(
      `${BASE64_ALPHABET[(triple >> 18) & 63]!}${BASE64_ALPHABET[(triple >> 12) & 63]!}${BASE64_ALPHABET[(triple >> 6) & 63]!}=`
    )
  }
  return groups.join('')
}
