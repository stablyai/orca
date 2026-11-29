import type { BrowserScreencastFrame as BrowserScreencastByteFrame } from '../../../../src/shared/browser/screencast/browser-screencast-protocol'

export {
  BrowserScreencastOpcode,
  decodeBrowserScreencastFrame,
  METADATA_KEYS,
  type BrowserScreencastFormat,
  type BrowserScreencastFrameMetadata
} from '../../../../src/shared/browser/screencast/browser-screencast-protocol'

export type { BrowserScreencastByteFrame }

export type BrowserScreencastFrame =
  | BrowserScreencastByteFrame
  | (Omit<BrowserScreencastByteFrame, 'image'> & ({ b64: string } | { url: string }))

export function readScreencastReady(
  payload: unknown
): { subscriptionId: string; frameAck: unknown } | null {
  if (
    typeof payload !== 'object' ||
    payload === null ||
    !('type' in payload) ||
    payload.type !== 'ready' ||
    !('subscriptionId' in payload) ||
    typeof payload.subscriptionId !== 'string'
  ) {
    return null
  }
  return {
    subscriptionId: payload.subscriptionId,
    frameAck: 'frameAck' in payload ? payload.frameAck : undefined
  }
}
