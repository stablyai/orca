import {
  decodeTerminalStreamFrame,
  decodeTerminalStreamJson,
  encodeTerminalStreamFrame,
  encodeTerminalStreamJson,
  TerminalStreamOpcode
} from '#shared/terminal/stream/terminal-stream-protocol'
import { REMOTE_PREVIEW_CLIENT_PREFIX } from '#shared/terminal/replay/terminal-preview'
import { TerminalMultiplexSubscribeFrame } from '../runtime/rpc/methods/terminal/stream-schemas'

// The server resolves the live leaf as for a pane. Only one slot can bind to this card.
export class BackendServerPreview {
  private streamId?: number | null

  constructor(
    readonly subscriptionId: string,
    readonly terminal: string
  ) {}

  control(bytes: unknown): Uint8Array | null {
    const frame = bytes instanceof Uint8Array ? decodeTerminalStreamFrame(bytes) : null
    if (!frame) {
      return null
    }
    if (this.streamId !== undefined) {
      if (frame.streamId !== this.streamId) {
        return null
      }
      const { opcode } = frame
      if (opcode === TerminalStreamOpcode.Unsubscribe) {
        // Detach releases the viewport. No later frame can reuse this slot.
        this.streamId = null
        return encodeTerminalStreamFrame(frame)
      }
      if (opcode === TerminalStreamOpcode.Input) {
        return frame.seq === 0 && !frame.flags ? encodeTerminalStreamFrame(frame) : null
      }
      return opcode === TerminalStreamOpcode.ClaimViewport ||
        opcode === TerminalStreamOpcode.Resize ||
        opcode === TerminalStreamOpcode.Ack ||
        opcode === TerminalStreamOpcode.SnapshotRequest
        ? encodeTerminalStreamFrame(frame)
        : null
    }
    if (frame.streamId !== 0 || frame.opcode !== TerminalStreamOpcode.Subscribe) {
      return null
    }
    const parsed = TerminalMultiplexSubscribeFrame.safeParse(
      decodeTerminalStreamJson(frame.payload)
    )
    if (!parsed.success) {
      return null
    }
    const { client, terminal, streamId, capabilities } = parsed.data
    if (
      terminal !== this.terminal ||
      streamId > 0x7fffffff ||
      client?.type !== 'desktop' ||
      !client.id.startsWith(REMOTE_PREVIEW_CLIENT_PREFIX)
    ) {
      return null
    }
    this.streamId = streamId
    return encodeTerminalStreamFrame({
      ...frame,
      payload: encodeTerminalStreamJson({
        streamId,
        terminal,
        client,
        capabilities: {
          ackOutput: capabilities?.ackOutput,
          ackOutputSourceRanges: capabilities?.ackOutputSourceRanges,
          desktopViewportClaims: capabilities?.desktopViewportClaims,
          inputQueryReplyFlag: capabilities?.inputQueryReplyFlag,
          writeUnavailable: capabilities?.writeUnavailable,
          endpointLossNotice: capabilities?.endpointLossNotice
        }
      })
    })
  }
}
