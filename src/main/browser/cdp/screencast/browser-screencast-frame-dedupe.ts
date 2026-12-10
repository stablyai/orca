import { Buffer } from 'node:buffer'
import type { BrowserScreencastFrameMetadata } from '../../../../shared/browser/screencast/browser-screencast-protocol'
import type { PendingScreencastFrame } from './browser-screencast-stream-types'

export type ScreencastDuplicateState = {
  lastEmittedImage: Uint8Array | null
  lastEmittedMeta: BrowserScreencastFrameMetadata | null
  lastEmittedRawBase64: string | null
  lastEmittedRawMeta: BrowserScreencastFrameMetadata | null
}

export function isDuplicateRawLiveScreencastFrame(
  state: ScreencastDuplicateState,
  hasPendingFrame: boolean,
  cleanMark: number | undefined,
  zoomFactor: number,
  rawBase64: string,
  rawMetadata: BrowserScreencastFrameMetadata
): boolean {
  const { lastEmittedRawBase64, lastEmittedRawMeta, lastEmittedMeta } = state
  if (
    hasPendingFrame ||
    lastEmittedRawBase64 === null ||
    lastEmittedRawMeta === null ||
    lastEmittedMeta === null
  ) {
    return false
  }
  if (
    lastEmittedRawBase64.length !== rawBase64.length ||
    lastEmittedMeta.cleanMark !== cleanMark ||
    lastEmittedMeta.zoomFactor !== zoomFactor ||
    lastEmittedRawMeta.deviceWidth !== rawMetadata.deviceWidth ||
    lastEmittedRawMeta.deviceHeight !== rawMetadata.deviceHeight ||
    lastEmittedRawMeta.scrollOffsetX !== rawMetadata.scrollOffsetX ||
    lastEmittedRawMeta.scrollOffsetY !== rawMetadata.scrollOffsetY ||
    lastEmittedRawMeta.pageScaleFactor !== rawMetadata.pageScaleFactor ||
    lastEmittedRawMeta.offsetTop !== rawMetadata.offsetTop
  ) {
    return false
  }
  return lastEmittedRawBase64 === rawBase64
}

export function isDuplicateDecodedScreencastFrame(
  state: ScreencastDuplicateState,
  frame: PendingScreencastFrame
): boolean {
  const { lastEmittedImage, lastEmittedMeta } = state
  if (!lastEmittedImage || !lastEmittedMeta) {
    return false
  }
  if (
    lastEmittedImage.byteLength !== frame.image.byteLength ||
    lastEmittedMeta.cleanMark !== frame.metadata.cleanMark ||
    lastEmittedMeta.zoomFactor !== frame.metadata.zoomFactor ||
    lastEmittedMeta.deviceWidth !== frame.metadata.deviceWidth ||
    lastEmittedMeta.deviceHeight !== frame.metadata.deviceHeight ||
    lastEmittedMeta.imageWidth !== frame.metadata.imageWidth ||
    lastEmittedMeta.imageHeight !== frame.metadata.imageHeight ||
    lastEmittedMeta.scrollOffsetX !== frame.metadata.scrollOffsetX ||
    lastEmittedMeta.scrollOffsetY !== frame.metadata.scrollOffsetY ||
    lastEmittedMeta.pageScaleFactor !== frame.metadata.pageScaleFactor ||
    lastEmittedMeta.offsetTop !== frame.metadata.offsetTop
  ) {
    return false
  }
  return (
    Buffer.compare(
      Buffer.from(
        lastEmittedImage.buffer,
        lastEmittedImage.byteOffset,
        lastEmittedImage.byteLength
      ),
      Buffer.from(frame.image.buffer, frame.image.byteOffset, frame.image.byteLength)
    ) === 0
  )
}
