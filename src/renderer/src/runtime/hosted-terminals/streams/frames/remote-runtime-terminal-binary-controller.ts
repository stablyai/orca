import {
  TerminalStreamOpcode,
  decodeTerminalStreamFrame,
  decodeTerminalStreamJson,
  decodeTerminalStreamText,
  decodeTerminalInputAck,
  type TerminalStreamFrame
} from '../../../../../../shared/terminal/stream/terminal-stream-protocol'
import { deliverTerminalDataWithDeferredCredit } from '@/lib/pane-manager/terminal-output/terminal-delivery-credit'
import {
  shouldDropE2eRemoteTerminalOutput,
  shouldHoldE2eRemoteTerminalAck
} from '../diagnostics/remote-runtime-terminal-e2e-control'
import { RemoteRuntimeTerminalBinarySnapshots } from '../../snapshots/remote-runtime-terminal-binary-snapshots'
import { terminalModeScanTail } from '../../../../../../shared/terminal/protocol/escape/terminal-mode-scan-tail'
import { ownRetainedString } from '../../../../../../shared/text/own-retained-string'
import type { RemoteRuntimeMultiplexedTerminalState } from '../remote-terminal-stream-state'

const ESC = '\x1b'
const CSI_C1 = '\x9b'
const ALT_SCREEN_EXIT_SEQUENCE = new RegExp(
  `(?:${ESC}\\[|${CSI_C1})\\?(?:\\d+;)*(?:1049|1047|47)(?:;\\d+)*l`,
  'u'
)
const ALT_SCREEN_EXIT_TAIL_LIMIT = 64

export abstract class RemoteRuntimeTerminalBinaryController extends RemoteRuntimeTerminalBinarySnapshots {
  protected handleBinary(bytes: Uint8Array<ArrayBufferLike>): void {
    if (!this.matchesCurrentEnvironmentRevision()) {
      this.closeForEnvironmentReplacement()
      return
    }
    const frame = decodeTerminalStreamFrame(bytes)
    if (!frame) {
      // Why: malformed framing cannot be credited safely; closing makes the server release every stream window.
      this.failConnection(new Error('Remote terminal stream received a malformed frame.'))
      return
    }
    const isOutput =
      frame.opcode === TerminalStreamOpcode.Output ||
      frame.opcode === TerminalStreamOpcode.OutputSpan
    const stream = this.streams.get(frame.streamId)
    if (!stream) {
      if (isOutput) {
        // Why: the renderer already disposed this stream; unsubscribe releases server credit that cannot reach a parser.
        this.sendFrame(frame.streamId, TerminalStreamOpcode.Unsubscribe)
      }
      return
    }
    if (isOutput && shouldDropE2eRemoteTerminalOutput(stream, frame.payload.byteLength)) {
      this.queueOutputAcknowledgement(stream, frame.payload.byteLength)
      return
    }
    // Control frames prove transport activity, not delivery of command output.
    stream.watchdog.recordInbound(isOutput)
    if (frame.opcode === TerminalStreamOpcode.WriteUnavailable) {
      stream.callbacks.onWriteUnavailable?.()
      return
    }
    if (frame.opcode === TerminalStreamOpcode.PausedOutputDropped) {
      if (!stream.supportsPausedOutputDropNotice) {
        return
      }
      stream.pausedOutputGapExpected = true
      stream.callbacks.onPausedOutputDropped?.()
      return
    }
    if (frame.opcode === TerminalStreamOpcode.InputAck) {
      if (!stream.supportsInputAck) {
        return
      }
      stream.callbacks.onInputAck?.(frame.seq, decodeTerminalInputAck(frame.payload))
      return
    }
    if (isOutput) {
      this.handleOutputFrame(frame, stream)
      return
    }
    this.handleSnapshotOrErrorFrame(frame, stream)
  }

  private handleOutputFrame(
    frame: TerminalStreamFrame,
    stream: RemoteRuntimeMultiplexedTerminalState
  ): void {
    const span =
      frame.opcode === TerminalStreamOpcode.OutputSpan
        ? decodeTerminalStreamJson<{
            data?: unknown
            rawLength?: unknown
            transformed?: unknown
          }>(frame.payload)
        : null
    const validSpan =
      frame.opcode !== TerminalStreamOpcode.OutputSpan ||
      (typeof span?.data === 'string' &&
        typeof span.rawLength === 'number' &&
        Number.isSafeInteger(span.rawLength) &&
        span.rawLength >= 0 &&
        span.transformed === true)
    const data =
      frame.opcode === TerminalStreamOpcode.OutputSpan
        ? validSpan
          ? (span!.data as string)
          : ''
        : decodeTerminalStreamText(frame.payload)
    const deliverOutput = (): void => {
      if (!validSpan) {
        // Malformed span JSON is framing, not terminal text; rendering it also corrupts raw sequence accounting.
        this.requestResyncSnapshot(stream)
        return
      }
      const rawLength =
        frame.opcode === TerminalStreamOpcode.OutputSpan && typeof span?.rawLength === 'number'
          ? span.rawLength
          : data.length
      const seq = typeof frame.seq === 'number' && frame.seq > 0 ? frame.seq : undefined
      // Older servers replay snapshot-covered chunks; ignore them or duplicate recovered output.
      if (
        typeof seq === 'number' &&
        typeof stream.recoverySnapshotSeq === 'number' &&
        seq <= stream.recoverySnapshotSeq
      ) {
        return
      }
      const resyncInFlight = stream.resyncInFlight
      // Keep live paint during recovery to avoid round-trip freezes (#18488). Keep expectedSeq at the gap so missing recovery remains retryable.
      if (
        !resyncInFlight &&
        !stream.pausedOutputGapExpected &&
        this.detectOutputGap(stream, seq, rawLength)
      ) {
        this.requestResyncSnapshot(stream)
        return
      }
      if (typeof seq === 'number' && !resyncInFlight) {
        stream.pausedOutputGapExpected = false
        stream.expectedSeq = seq
        stream.commandProbeBaselineSeq = undefined
      }
      stream.callbacks.onData(data, {
        seq,
        rawLength,
        ...(frame.opcode === TerminalStreamOpcode.OutputSpan ? { transformed: true } : {})
      })
      if (stream.recoveryHistoryDeferred && !stream.resyncInFlight && data.length > 0) {
        const combined = stream.recoveryAltExitTail + data
        if (ALT_SCREEN_EXIT_SEQUENCE.test(combined)) {
          stream.recoveryAltExitTail = ''
          this.requestResyncSnapshot(stream)
        } else {
          stream.recoveryAltExitTail = ownRetainedString(
            terminalModeScanTail(combined, ALT_SCREEN_EXIT_TAIL_LIMIT)
          )
        }
      }
    }
    if (!stream.acknowledgeOutput) {
      deliverOutput()
      return
    }
    try {
      const settleWatchdog = stream.watchdog.beginOutputDelivery(frame.payload.byteLength)
      deliverTerminalDataWithDeferredCredit(() => {
        settleWatchdog()
        if (shouldHoldE2eRemoteTerminalAck(stream.terminal)) {
          stream.heldAckBytes += frame.payload.byteLength
        } else {
          this.queueOutputAcknowledgement(stream, frame.payload.byteLength)
        }
      }, deliverOutput)
    } catch (error) {
      this.failConnection(
        error instanceof Error ? error : new Error('Remote terminal output delivery failed.')
      )
    }
  }
}
