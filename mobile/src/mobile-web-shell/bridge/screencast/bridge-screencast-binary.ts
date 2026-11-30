import {
  BrowserScreencastOpcode,
  type BrowserScreencastFrame
} from '../../../browser/screencast/browser-screencast-protocol'
import type { BridgeHostMessage } from '../protocol/bridge-envelope'

export type BridgeBinaryEvent = Extract<
  Extract<BridgeHostMessage, { type: 'event' }>,
  { binary: unknown }
>['binary']

export function decodeBridgeScreencastFrame(event: BridgeBinaryEvent): BrowserScreencastFrame {
  return {
    opcode: BrowserScreencastOpcode.Frame,
    seq: event.frameSeq,
    format: event.format,
    metadata: event.metadata,
    ...('url' in event ? { url: event.url } : { b64: event.b64 })
  }
}
