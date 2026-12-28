import {
  decodeBrowserScreencastFrame,
  type BrowserScreencastFrameMetadata
} from '../../../../../shared/browser/screencast/browser-screencast-protocol'
import { decodeRemoteBrowserFrameUrl } from './remote-browser-page-input-model'
import type { RemoteBrowserStreamToken } from './remote-browser-stream-tokens'

export type RemoteBrowserFrameDecodePacer = {
  enqueue: (token: RemoteBrowserStreamToken, bytes: Uint8Array<ArrayBufferLike>) => void
  clear: () => void
}

/** Single-slot latest-wins image decode pacer that reuses one offscreen Image probe and avoids Blob copies. */
export function createRemoteBrowserFrameDecodePacer(args: {
  isCurrentToken: (token: RemoteBrowserStreamToken) => boolean
  nextGeneration: () => number
  isCurrentGeneration: (generation: number) => boolean
  onDecoded: (url: string, metadata: BrowserScreencastFrameMetadata) => void
}): RemoteBrowserFrameDecodePacer {
  let decoding = false
  let queued: { token: RemoteBrowserStreamToken; bytes: Uint8Array<ArrayBufferLike> } | null = null
  let probe: HTMLImageElement | null = null

  const pump = (): void => {
    if (decoding || !queued) {
      return
    }
    const item = queued
    queued = null
    if (!args.isCurrentToken(item.token)) {
      return
    }
    const frame = decodeBrowserScreencastFrame(item.bytes)
    if (!frame) {
      return
    }
    const imageBytes =
      frame.image.buffer instanceof ArrayBuffer
        ? new Uint8Array(frame.image.buffer, frame.image.byteOffset, frame.image.byteLength)
        : new Uint8Array(frame.image)
    const nextUrl = URL.createObjectURL(new Blob([imageBytes], { type: `image/${frame.format}` }))
    const generation = args.nextGeneration()
    decoding = true
    if (!probe) {
      probe = new window.Image()
    }
    void decodeRemoteBrowserFrameUrl(nextUrl, probe)
      .then(() => {
        if (!args.isCurrentGeneration(generation) || !args.isCurrentToken(item.token)) {
          URL.revokeObjectURL(nextUrl)
          return
        }
        args.onDecoded(nextUrl, frame.metadata)
      })
      .catch(() => {
        URL.revokeObjectURL(nextUrl)
      })
      .finally(() => {
        decoding = false
        if (queued) {
          pump()
        }
      })
  }

  return {
    enqueue(token, bytes) {
      if (!args.isCurrentToken(token)) {
        return
      }
      queued = { token, bytes }
      pump()
    },
    clear() {
      queued = null
    }
  }
}
