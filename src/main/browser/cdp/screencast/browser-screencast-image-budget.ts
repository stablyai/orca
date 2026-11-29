import { nativeImage, type NativeImage } from 'electron'
import {
  BROWSER_SCREENCAST_HEADER_BYTES,
  BROWSER_SCREENCAST_MAX_METADATA_BYTES
} from '../../../../shared/browser/screencast/browser-screencast-protocol'
import { REMOTE_RUNTIME_MAX_OUTBOUND_BINARY_FRAME_BYTES } from '../../../../shared/remote-runtime/remote-runtime-memory-limits'
import type { BrowserScreencastOptions } from './browser-screencast-stream-types'
import { scaleSnapshotToFit } from './browser-screencast-viewport-fit'

const MAX_IMAGE_BYTES =
  REMOTE_RUNTIME_MAX_OUTBOUND_BINARY_FRAME_BYTES -
  BROWSER_SCREENCAST_MAX_METADATA_BYTES -
  BROWSER_SCREENCAST_HEADER_BYTES

export function fitScreencastImageBytes(bytes: Buffer, options: BrowserScreencastOptions): Buffer {
  return bytes.byteLength <= MAX_IMAGE_BYTES
    ? bytes
    : encodeScreencastCapture(nativeImage.createFromBuffer(bytes), options, options.quality)
}

export function encodeScreencastCapture(
  capture: NativeImage,
  options: BrowserScreencastOptions,
  quality: number
): Buffer {
  let fitted = scaleSnapshotToFit(capture, options)
  const encode = (): Buffer => (options.format === 'png' ? fitted.toPNG() : fitted.toJPEG(quality))
  let bytes = encode()
  if (!options.hd || bytes.byteLength <= MAX_IMAGE_BYTES) {
    return bytes
  }
  quality = Math.min(quality, options.quality, 72)
  if (options.format === 'jpeg') {
    bytes = encode()
  }
  // A shared PNG lane can exceed the wire cap even at the HD pixel limit.
  while (bytes.byteLength > MAX_IMAGE_BYTES) {
    const { width, height } = fitted.getSize()
    if (width <= 1 && height <= 1) {
      return Buffer.alloc(0)
    }
    fitted = fitted.resize({
      width: Math.max(1, Math.floor(width / 2)),
      height: Math.max(1, Math.floor(height / 2))
    })
    bytes = encode()
  }
  return bytes
}
