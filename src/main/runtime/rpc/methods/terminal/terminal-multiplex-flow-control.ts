import { TERMINAL_MULTIPLEX_RECOVERY_SCROLLBACK_ROWS } from '../../../../../shared/terminal/stream/terminal-multiplex-flow-control'
import { drainTerminalMultiplexRoundRobin } from '../../terminal/terminal-multiplex-round-robin'
import {
  sendSnapshotFrames,
  serializeBudgetedRequestedSnapshot
} from './terminal-snapshot-publication'
import {
  isMultiplexStreamAttached,
  type TerminalMultiplexConnection
} from './terminal-multiplex-connection'
import { missesPausedOutput } from './terminal-multiplex-output-pause'
import type { TerminalMultiplexStream } from './terminal-stream-types'
import {
  ackLinkHasRoomForHistory,
  creditAckWindow,
  releaseAckPendingHoldbackIfDrained
} from './terminal-multiplex-ack-window'
import {
  canShowEndAtOnce,
  continueBehindImage,
  holdOutputLostAfterSnapshot,
  isBehindSentOutput,
  MAX_IMAGE_RETRIES,
  takeImageAndReadAhead
} from './terminal-multiplex-recovery-image'
import type { TerminalOutputFrameChunk } from '../../terminal/terminal-output-frame-chunks'
import {
  markYieldedQueriesDiscardedInFrames,
  replaySnapshotCoveredQueries
} from './terminal-multiplex-yielded-queries'

export function installMultiplexFlowControl(state: TerminalMultiplexConnection): void {
  const { runtime, streams } = state
  const linkHasRoomForHistory = (stream: TerminalMultiplexStream): boolean =>
    ackLinkHasRoomForHistory(state, stream)
  state.sendAckRecoverySnapshot = async (stream: TerminalMultiplexStream): Promise<void> => {
    if (
      !isMultiplexStreamAttached(state, stream) ||
      stream.outputPaused ||
      stream.exitDrainTimer ||
      stream.ackRecoverySnapshotInFlight ||
      // Images bypass ACK windows, so one per drained window keeps a slow link from queueing them without bound.
      stream.ackRecoveryAwaitedBytes > 0
    ) {
      return
    }
    stream.ackRecoverySnapshotInFlight = true
    stream.ackRecoveryImageOutdated = false
    // The image shows all that was lost before it is taken.
    stream.droppedThroughSeq = 0
    const numbering = runtime.parts.output.outputSequences.numberingOf(stream.ptyId)
    const imageBefore = stream.recoveryImage
    try {
      // Replace client history after dropped output; its retained history no longer reaches this screen.
      const { screens } = runtime.parts
      const end = stream.owesEnd
        ? await serializeBudgetedRequestedSnapshot(
            {
              serializeAuthoritativeTerminalBuffer: (ptyId, opts) =>
                screens.serializeMainTerminalBuffer(ptyId, opts)
            },
            stream.ptyId,
            0
          )
        : null
      stream.owesEnd = false
      const carriesHistory = end === null && linkHasRoomForHistory(stream)
      const takeImage = () =>
        takeImageAndReadAhead(stream, () =>
          serializeBudgetedRequestedSnapshot(
            screens,
            stream.ptyId,
            carriesHistory ? TERMINAL_MULTIPLEX_RECOVERY_SCROLLBACK_ROWS : 0
          )
        )
      let serialized = end
        ? await takeImageAndReadAhead(stream, async () => end)
        : await takeImage()
      const isReplaced = (): boolean =>
        stream.recoveryImage !== null &&
        (stream.recoveryImage !== imageBefore || !stream.ackRecoveryHistoryOwed) &&
        stream.recoveryImage.numbering === numbering &&
        (serialized?.seq ?? Infinity) < stream.recoveryImage.seq
      for (
        let retry = 0;
        retry < MAX_IMAGE_RETRIES &&
        !isReplaced() &&
        isBehindSentOutput(stream, numbering, serialized);
        retry += 1
      ) {
        serialized = await takeImage()
      }
      if (
        !isMultiplexStreamAttached(state, stream) ||
        stream.outputPaused ||
        stream.exitDrainTimer
      ) {
        return
      }
      if (!serialized) {
        throw new Error('Remote terminal recovery snapshot unavailable.')
      }
      // Overflow still queues, so batched covered output reaches the cutoff below instead of settling queries the viewer drops.
      stream.outputBatcher.flush()
      if (isReplaced()) {
        // The viewer has a newer image, and what that shows is no longer queued.
        stream.ackPendingOutputOverflowed =
          stream.ackRecoveryImageOutdated ||
          holdOutputLostAfterSnapshot(state, stream, stream.recoveryImage!.seq)
        return
      }
      if (missesPausedOutput(stream, numbering, serialized)) {
        stream.ackPendingOutputOverflowed = true
        return
      }
      const displayMode = runtime.parts.views.getMobileDisplayMode(stream.ptyId)
      const publication = sendSnapshotFrames(
        (opcode, payload) =>
          isMultiplexStreamAttached(state, stream) &&
          state.sendFrame(stream.streamId, opcode, payload),
        {
          kind: 'scrollback',
          cols: serialized.cols,
          rows: serialized.rows,
          displayMode,
          reason: 'ack-pending-overflow',
          seq: serialized.seq,
          source: serialized.source,
          kittyKeyboardFlags: serialized.kittyKeyboardFlags,
          alternateScreen: serialized.alternateScreen,
          terminalOwner: serialized.terminalOwner,
          lastTitle: serialized.lastTitle,
          mode2031Subscribed:
            !stream.isMobile && runtime.parts.output.isMode2031Subscribed(stream.ptyId),
          truncatedByByteBudget: serialized.truncatedByByteBudget,
          scrollbackRows: serialized.scrollbackRows,
          // The output that follows may start inside the escape sequence this image ends in.
          pendingEscapeTailAnsi: stream.readsCoveredOutput
            ? // '' tells the app that there is none.
              (serialized.pendingEscapeTailAnsi ?? '')
            : undefined,
          data: serialized.data
        }
      )
      if (!publication.published) {
        throw new Error('Remote terminal recovery snapshot was not published.')
      }
      stream.ackRecoveryAwaitedBytes = stream.ackInFlightBytes
      if (state.linkEstimate.enabled) {
        state.linkEstimate.noteImageSent(publication.bytes)
      }
      if (!isMultiplexStreamAttached(state, stream)) {
        throw new Error('Remote terminal recovery snapshot stream detached.')
      }
      let losesOutput = false
      if (typeof serialized.seq === 'number' && stream.readsCoveredOutput) {
        const { seq, pendingEscapeTailAnsi } = serialized
        continueBehindImage(state, stream, { seq, pendingEscapeTailAnsi, numbering })
        losesOutput = holdOutputLostAfterSnapshot(state, stream, seq)
        stream.owesEnd = losesOutput && end === null && canShowEndAtOnce(state, stream)
      } else if (typeof serialized.seq === 'number') {
        const snapshotSeq = serialized.seq
        const isCovered = (chunk: TerminalOutputFrameChunk): boolean =>
          typeof chunk.seq === 'number' && chunk.seq <= snapshotSeq
        markYieldedQueriesDiscardedInFrames(stream, stream.ackPendingOutput.filter(isCovered))
        const retained = stream.ackPendingOutput.filter((chunk) => !isCovered(chunk))
        stream.ackPendingOutput = retained
        stream.ackPendingOutputBytes = retained.reduce(
          (total, chunk) => total + chunk.bytes.byteLength,
          0
        )
        releaseAckPendingHoldbackIfDrained(state, stream)
      }
      stream.ackPendingOutputOverflowed = stream.ackRecoveryImageOutdated || losesOutput
      stream.ackRecoveryHistoryOwed = !carriesHistory
      if (!stream.readsCoveredOutput) {
        replaySnapshotCoveredQueries(state, stream, [], serialized.seq)
      }
    } catch (error) {
      if (!isMultiplexStreamAttached(state, stream) || stream.exitDrainTimer) {
        return
      }
      state.sendStreamError(
        stream.streamId,
        error instanceof Error ? error.message : 'Remote terminal recovery snapshot failed.'
      )
      state.detachStream(stream.streamId, 'unverifiable')
    } finally {
      if (streams.get(stream.streamId) === stream) {
        stream.ackRecoverySnapshotInFlight = false
        state.flushAllAckPendingOutput()
      }
    }
  }
  state.flushAckPendingOutput = (
    stream: TerminalMultiplexStream,
    maxChunks = Number.POSITIVE_INFINITY
  ): number => {
    if (stream.outputPaused) {
      return 0
    }
    if (stream.ackPendingOutputOverflowed) {
      void state.sendAckRecoverySnapshot(stream)
      return 0
    }
    let flushed = 0
    while (
      flushed < stream.ackPendingOutput.length &&
      flushed < maxChunks &&
      state.canSendAckGatedOutput(stream, stream.ackPendingOutput[flushed]!.bytes.byteLength)
    ) {
      if (!state.sendAckGatedOutput(stream, stream.ackPendingOutput[flushed]!, true)) {
        return flushed
      }
      flushed += 1
    }
    if (flushed > 0) {
      stream.ackPendingOutput.splice(0, flushed)
      stream.ackPendingOutputBytes = stream.ackPendingOutput.reduce(
        (total, pending) => total + pending.bytes.byteLength,
        0
      )
      if (stream.exitDrainTimer && stream.ackPendingOutput.length === 0) {
        // Detach releases shared credit and runs the scheduler again, so finish outside this round.
        queueMicrotask(() => {
          if (isMultiplexStreamAttached(state, stream)) {
            state.detachStream(stream.streamId, 'exited')
          }
        })
      }
    }
    releaseAckPendingHoldbackIfDrained(state, stream)
    if (
      stream.ackRecoveryHistoryOwed &&
      stream.ackPendingOutput.length === 0 &&
      // Flagging overflow while the gate holds the image would queue live output (echo) behind it.
      stream.ackRecoveryAwaitedBytes === 0 &&
      linkHasRoomForHistory(stream)
    ) {
      // The flood settled: one recovery now replaces the screen-only image and its history.
      stream.ackPendingOutputOverflowed = true
      void state.sendAckRecoverySnapshot(stream)
    }
    return flushed
  }
  state.flushAllAckPendingOutput = (): void => {
    const ordered = Array.from(streams.values())
    state.ackFlushCursorStreamId = drainTerminalMultiplexRoundRobin({
      streams: ordered,
      cursorStreamId: state.ackFlushCursorStreamId,
      canContinue: () => !state.closed,
      drainOne: (stream) => {
        if (streams.get(stream.streamId) !== stream) {
          return false
        }
        if (state.flushAckPendingOutput(stream, 1) > 0) {
          return true
        }
        return false
      }
    })
  }
  state.acknowledgeOutput = (stream: TerminalMultiplexStream, bytes: number): void => {
    if (!stream.ackOutput || bytes <= 0) {
      return
    }
    const acknowledged = creditAckWindow(state, stream, bytes)
    if (state.linkEstimate.enabled) {
      state.linkEstimate.noteAcknowledged(stream, acknowledged)
    }
    state.flushAllAckPendingOutput()
    if (stream.ackPendingOutput.length === 0 && !stream.ackPendingOutputOverflowed) {
      stream.ackOutputWaited = false
    }
  }
}
