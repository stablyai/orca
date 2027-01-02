// Offloads animated GIF/APNG decoding, scaling, and APNG encoding off the renderer main thread.
import {
  processAnimatedAvatar,
  recompressAnimatedApng,
  type AnimatedAvatarResult
} from './animated-bot-avatar'

export type AnimatedAvatarWorkerRequest =
  | { kind: 'process'; bytes: Uint8Array }
  | { kind: 'recompress'; bytes: Uint8Array; maxBytes: number }

export type AnimatedAvatarWorkerResponse =
  | { ok: true; kind: 'process'; result: AnimatedAvatarResult | null }
  | { ok: true; kind: 'recompress'; apng: Uint8Array }
  | { ok: false; message: string }

self.onmessage = (event: MessageEvent<AnimatedAvatarWorkerRequest>): void => {
  const request = event.data
  try {
    if (request.kind === 'process') {
      const response: AnimatedAvatarWorkerResponse = {
        ok: true,
        kind: 'process',
        result: processAnimatedAvatar(request.bytes)
      }
      self.postMessage(response)
      return
    }
    const response: AnimatedAvatarWorkerResponse = {
      ok: true,
      kind: 'recompress',
      apng: recompressAnimatedApng(request.bytes, request.maxBytes)
    }
    self.postMessage(response)
  } catch (error) {
    const response: AnimatedAvatarWorkerResponse = {
      ok: false,
      message: error instanceof Error ? error.message : 'bot_avatar_invalid'
    }
    self.postMessage(response)
  }
}
