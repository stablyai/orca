import {
  decodeMediaFileStreamFrame,
  mediaFileStreamIdOf,
  type MediaFileStreamEvent
} from '../../../../src/shared/file-content/media-file-stream'
import { encodeBase64 } from '../../mobile-web-shell/bridge/screencast/bridge-screencast-encoder'

type Stream = { method: string; params: unknown; listener?: (result: unknown) => void }

/** This client reads raw frames, so the host needn't send a file stream as base64. */
export function withMediaFileStreamFrames(method: string, params: unknown): unknown {
  return typeof params === 'object' && mediaFileStreamIdOf(method, params) !== null
    ? { ...params, binaryFrames: true }
    : params
}

/** Hands a raw file frame to its stream as the `data` event a page reads; false for any other frame. */
export function deliverMediaFileStreamFrame(bytes: Uint8Array, streams: Iterable<Stream>): boolean {
  const frame = decodeMediaFileStreamFrame(bytes)
  if (!frame) {
    return false
  }
  for (const { method, params, listener } of streams) {
    if (listener && mediaFileStreamIdOf(method, params) === frame.streamId) {
      listener({
        type: 'data',
        offset: frame.offset,
        contentBase64: encodeBase64(frame.bytes)
      } satisfies MediaFileStreamEvent)
      break
    }
  }
  return true
}
