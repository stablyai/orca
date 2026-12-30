import {
  TerminalStreamOpcode,
  encodeTerminalInputAck,
  encodeTerminalStreamFrame,
  encodeTerminalStreamJson,
  encodeTerminalStreamText
} from '../../../../../shared/terminal/stream/terminal-stream-protocol'
import { appendAckPendingOutput } from './terminal-stream-replay'
import { notePausedOutputDropped } from './terminal-multiplex-paused-output-drop'
import {
  markYieldedQueriesDiscardedInFrames,
  settleDeliveredYieldedQueries,
  settleReplayedYieldedQuery
} from './terminal-multiplex-yielded-queries'
import {
  noteOutputBeforeQueue,
  takeOutputAfterRecoveryImage
} from './terminal-multiplex-recovery-image'
import {
  isMultiplexStreamAttached,
  type TerminalMultiplexConnection
} from './terminal-multiplex-connection'
import type { TerminalOutputFrameChunk } from '../../terminal/terminal-output-frame-chunks'
import type { TerminalStreamInputOutcome } from './terminal-input-delivery'
import type { TerminalMultiplexStream } from './terminal-stream-types'
import {
  ackPendingOutputBudgetBytes,
  ackWindowAdmits,
  chargeAckWindow,
  noteAckGatedSend
} from './terminal-multiplex-ack-window'
import type { RpcBinarySendResult } from '../../transports/rpc-binary-sender'

export function installMultiplexFrameDelivery(state: TerminalMultiplexConnection): void {
  const { sendBinary, emit } = state
  state.sendFrame = (
    streamId: number,
    opcode: TerminalStreamOpcode,
    payload: Uint8Array<ArrayBufferLike> = new Uint8Array(),
    seq?: number
  ): boolean => {
    if (state.closed) {
      return false
    }
    // Seq-less output uses sentinel zero; a control cursor would corrupt client drop tracking.
    const isOutput =
      opcode === TerminalStreamOpcode.Output || opcode === TerminalStreamOpcode.OutputSpan
    const resolvedSeq = seq ?? (isOutput ? 0 : state.cursor++)
    let sent: RpcBinarySendResult
    try {
      sent = sendBinary(
        encodeTerminalStreamFrame({ opcode, streamId, seq: resolvedSeq, payload }),
        {
          compressible: true
        }
      )
    } catch {
      state.closeMultiplex()
      return false
    }
    if (sent === false) {
      // False means transport discarded the frame; only reconnect supplies an authoritative retry snapshot.
      state.closeMultiplex()
      return false
    }
    return true
  }
  state.sendStreamError = (streamId: number, message: string): void => {
    state.sendFrame(streamId, TerminalStreamOpcode.Error, encodeTerminalStreamText(message))
    emit({ type: 'error', streamId, message })
  }
  state.notifyStreamWriteUnavailable = (
    stream: TerminalMultiplexStream,
    outcome: TerminalStreamInputOutcome
  ): void => {
    if (
      !isMultiplexStreamAttached(state, stream) ||
      outcome !== 'rejected' ||
      !stream.supportsWriteUnavailable
    ) {
      return
    }
    state.sendFrame(stream.streamId, TerminalStreamOpcode.WriteUnavailable)
  }
  state.sendInputAck = (stream, appliedSeq, kind): void => {
    // Detached-stream clients resend on successors, which acknowledge again.
    if (!isMultiplexStreamAttached(state, stream) || stream.inputSessionId === null) {
      return
    }
    state.sendFrame(
      stream.streamId,
      TerminalStreamOpcode.InputAck,
      encodeTerminalInputAck(kind),
      appliedSeq
    )
  }
  state.sendResizedFrame = (
    stream: TerminalMultiplexStream,
    event: { cols: number; rows: number; displayMode: string; reason: string; seq?: number }
  ): void => {
    stream.lastResizeCols = event.cols
    state.sendFrame(
      stream.streamId,
      TerminalStreamOpcode.Resized,
      encodeTerminalStreamJson({
        cols: event.cols,
        rows: event.rows,
        displayMode: event.displayMode,
        reason: event.reason,
        seq: event.seq
      })
    )
  }
  state.canSendAckGatedOutput = (stream: TerminalMultiplexStream, bytes: number): boolean => {
    if (!stream.ackOutput) {
      return true
    }
    return ackWindowAdmits(state, stream, bytes)
  }
  state.sendAckGatedOutput = (
    stream: TerminalMultiplexStream,
    chunk: TerminalOutputFrameChunk,
    fromBacklog = false
  ): boolean => {
    const sent = state.sendFrame(
      stream.streamId,
      chunk.opcode ?? TerminalStreamOpcode.Output,
      chunk.bytes,
      chunk.seq
    )
    if (!sent) {
      return false
    }
    if (chunk.replayedQuery) {
      settleReplayedYieldedQuery(stream, chunk.replayedQuery)
    } else {
      settleDeliveredYieldedQueries(stream, chunk.seq)
    }
    noteOutputBeforeQueue(stream, chunk)
    if (stream.ackOutput) {
      if (state.linkEstimate.enabled) {
        noteAckGatedSend(
          state,
          stream,
          chunk.bytes.byteLength,
          fromBacklog || stream.ackOutputWaited
        )
      }
      chargeAckWindow(state, stream, chunk.bytes.byteLength)
    }
    return true
  }
  state.queueOrSendOutput = (
    stream: TerminalMultiplexStream,
    arrived: TerminalOutputFrameChunk
  ): void => {
    if (!isMultiplexStreamAttached(state, stream)) {
      return
    }
    if (stream.outputPaused) {
      notePausedOutputDropped(state, stream)
      return
    }
    const chunk = takeOutputAfterRecoveryImage(state, stream, arrived)
    if (!chunk) {
      return
    }
    if (
      stream.ackPendingOutputOverflowed ||
      stream.ackPendingOutput.length > 0 ||
      !state.canSendAckGatedOutput(stream, chunk.bytes.byteLength)
    ) {
      stream.ackOutputWaited = true
      const dropped = appendAckPendingOutput(
        stream,
        chunk,
        ackPendingOutputBudgetBytes(state, stream)
      )
      for (const lost of dropped) {
        noteOutputBeforeQueue(stream, lost)
      }
      stream.droppedThroughSeq = dropped.findLast(({ seq }) => seq)?.seq ?? stream.droppedThroughSeq
      markYieldedQueriesDiscardedInFrames(stream, dropped)
      return
    }
    state.sendAckGatedOutput(stream, chunk)
  }
}
