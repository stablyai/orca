import {
  encodeTerminalStreamFrame,
  TerminalStreamOpcode
} from '../../../../../shared/terminal/stream/terminal-stream-protocol'
import type { RpcBinarySender } from '../../transports/rpc-binary-sender'
import type { TerminalOutputMeta } from '../../terminal/terminal-output-frame-chunks'
import { iterateStreamOutputFrames } from './terminal-stream-resume-ledger'
import type { registerTerminalStreamToken } from './terminal-stream-tokens'

export function terminalBinaryFrameDelivery(
  streamId: number,
  sendBinary: RpcBinarySender,
  isClosed: () => boolean,
  streamToken: () => ReturnType<typeof registerTerminalStreamToken> | null
) {
  let cursor = 0
  const sendFrame = (
    opcode: TerminalStreamOpcode,
    payload: Uint8Array<ArrayBufferLike> = new Uint8Array(),
    frameSeq = cursor++
  ): void => {
    if (isClosed()) {
      return
    }
    streamToken()?.ledger?.noteSentFrame(opcode)
    sendBinary(encodeTerminalStreamFrame({ opcode, streamId, seq: frameSeq, payload }), {
      compressible: true
    })
  }
  const sendOutputFrames = (data: string, meta?: TerminalOutputMeta): void => {
    // Phones without OutputSpan support still need the unsequenced text form.
    for (const chunk of iterateStreamOutputFrames(streamToken()?.ledger, data, meta)) {
      sendFrame(chunk.opcode ?? TerminalStreamOpcode.Output, chunk.bytes, chunk.seq)
    }
  }
  return { sendFrame, sendOutputFrames }
}
