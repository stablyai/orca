import {
  TERMINAL_STREAM_INPUT_FLAG_QUERY_REPLY,
  TerminalStreamOpcode,
  encodeTerminalStreamJson,
  encodeTerminalStreamText
} from '../../../../../../shared/terminal/stream/terminal-stream-protocol'
import {
  TERMINAL_MULTIPLEX_ACK_BATCH_BYTES,
  TERMINAL_MULTIPLEX_ACK_FLUSH_MS,
  type TerminalOutputCadence
} from '../../../../../../shared/terminal/stream/terminal-multiplex-flow-control'
import { RemoteRuntimeTerminalSnapshotController } from '../../snapshots/remote-runtime-terminal-snapshot-controller'
import { clearAckFlushTimer } from '../remote-terminal-stream-disposal'
import type { RemoteRuntimeMultiplexedTerminalState } from '../remote-terminal-stream-state'

export abstract class RemoteRuntimeTerminalFlowController extends RemoteRuntimeTerminalSnapshotController {
  private acknowledgeOutput(stream: RemoteRuntimeMultiplexedTerminalState, bytes: number): boolean {
    if (stream.acknowledgeOutputSourceRanges && stream.streamGeneration) {
      const ackedEndByte = stream.sourceAckedEndByte + bytes
      const sent = this.sendFrame(
        stream.streamId,
        TerminalStreamOpcode.Ack,
        encodeTerminalStreamJson({
          streamGeneration: stream.streamGeneration,
          ackedEndByte
        })
      )
      if (sent) {
        stream.sourceAckedEndByte = ackedEndByte
      }
      return sent
    }
    return this.sendFrame(
      stream.streamId,
      TerminalStreamOpcode.Ack,
      encodeTerminalStreamJson({ bytes })
    )
  }

  // Why: sendFrame gates on readiness alone; a dropped handle would still report success.
  protected isRegisteredStream(stream: RemoteRuntimeMultiplexedTerminalState): boolean {
    return this.streams.get(stream.streamId) === stream
  }

  protected sendInput(
    stream: RemoteRuntimeMultiplexedTerminalState,
    text: string,
    inputSeq?: number,
    queryReply = false
  ): boolean {
    const sent = this.sendFrame(
      stream.streamId,
      TerminalStreamOpcode.Input,
      encodeTerminalStreamText(text),
      stream.supportsInputAck ? inputSeq : undefined,
      queryReply ? TERMINAL_STREAM_INPUT_FLAG_QUERY_REPLY : 0
    )
    if (sent && !stream.outputPaused) {
      stream.watchdog.recordCommandInput(text)
    }
    return sent
  }

  protected setOutputPaused(
    stream: RemoteRuntimeMultiplexedTerminalState,
    paused: boolean
  ): boolean {
    if (!stream.supportsOutputPause || !this.isRegisteredStream(stream)) {
      return false
    }
    if (stream.outputPaused === paused) {
      return true
    }
    const sent = this.sendFrame(
      stream.streamId,
      TerminalStreamOpcode.SetOutputPaused,
      encodeTerminalStreamJson({ paused })
    )
    if (sent) {
      stream.outputPaused = paused
    }
    return sent
  }

  protected setOutputCadence(
    stream: RemoteRuntimeMultiplexedTerminalState,
    cadence: TerminalOutputCadence
  ): void {
    stream.outputCadence = cadence
    this.syncOutputCadence(stream)
  }

  protected syncOutputCadence(stream: RemoteRuntimeMultiplexedTerminalState): void {
    if (
      !stream.supportsOutputCadence ||
      stream.outputCadence === stream.hostOutputCadence ||
      !this.isRegisteredStream(stream)
    ) {
      return
    }
    const cadence = stream.outputCadence
    if (
      this.sendFrame(
        stream.streamId,
        TerminalStreamOpcode.SetOutputCadence,
        encodeTerminalStreamJson({ cadence })
      )
    ) {
      stream.hostOutputCadence = cadence
    }
  }

  protected queueOutputAcknowledgement(
    stream: RemoteRuntimeMultiplexedTerminalState,
    bytes: number
  ): boolean {
    if (!this.isRegisteredStream(stream)) {
      return true
    }
    stream.pendingAckBytes += bytes
    if (stream.pendingAckBytes >= TERMINAL_MULTIPLEX_ACK_BATCH_BYTES) {
      return this.flushOutputAcknowledgement(stream)
    }
    this.scheduleOutputAcknowledgementFlush(stream)
    return true
  }

  private scheduleOutputAcknowledgementFlush(stream: RemoteRuntimeMultiplexedTerminalState): void {
    if (stream.ackFlushTimer !== null) {
      return
    }
    stream.ackFlushTimer = setTimeout(() => {
      stream.ackFlushTimer = null
      this.flushOutputAcknowledgement(stream)
    }, TERMINAL_MULTIPLEX_ACK_FLUSH_MS)
  }

  protected flushOutputAcknowledgement(stream: RemoteRuntimeMultiplexedTerminalState): boolean {
    clearAckFlushTimer(stream)
    const bytes = stream.pendingAckBytes
    if (bytes <= 0) {
      return true
    }
    stream.pendingAckBytes = 0
    if (this.acknowledgeOutput(stream, bytes)) {
      // Why: only a frame the transport took reopens the host's send window.
      stream.watchdog.recordOutputAcknowledged(bytes)
      return true
    }
    // Why guarded: a failed send may have torn the stream down, and re-charging a dropped stream reschedules itself forever.
    if (this.isRegisteredStream(stream)) {
      // Why re-charged: dropping an unsent ack shrinks the host window for the stream's life, and the only retry trigger is the output that shrunken window blocks.
      stream.pendingAckBytes += bytes
      this.scheduleOutputAcknowledgementFlush(stream)
    }
    return false
  }

  getStreamsForE2e(): Iterable<RemoteRuntimeMultiplexedTerminalState> {
    return this.streams.values()
  }

  forceErrorForE2e(terminals: ReadonlySet<string>, message: string): number {
    let dispatched = 0
    for (const stream of this.streams.values()) {
      if (terminals.has(stream.terminal)) {
        stream.callbacks.onError?.(message)
        dispatched += 1
      }
    }
    return dispatched
  }

  releaseHeldAcksForE2e(): number {
    let released = 0
    for (const stream of this.streams.values()) {
      if (stream.heldAckBytes <= 0) {
        continue
      }
      const bytes = stream.heldAckBytes
      stream.heldAckBytes = 0
      if (this.queueOutputAcknowledgement(stream, bytes)) {
        released += bytes
      }
    }
    return released
  }

  sendInputForE2e(terminal: string, text: string): number {
    let sent = 0
    for (const stream of this.streams.values()) {
      if (stream.terminal === terminal && this.sendInput(stream, text)) {
        sent += 1
      }
    }
    return sent
  }
}
