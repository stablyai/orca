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
import type { TerminalMultiplexStream } from './terminal-stream-types'
import {
  ackLinkHasRoomForHistory,
  creditAckWindow,
  releaseAckPendingHoldbackIfDrained
} from './terminal-multiplex-ack-window'
import {
  dropQueuedOutputShownBySnapshot,
  holdOutputLostAfterSnapshot,
  noteSentImage
} from './terminal-multiplex-recovery-image'
import { replaySnapshotCoveredQueries } from './terminal-multiplex-yielded-queries'

function isOlderThanAnswer(
  { answeredImage }: TerminalMultiplexStream,
  seq: number | undefined,
  numbering: number
): boolean {
  return seq !== undefined && answeredImage?.numbering === numbering && seq < answeredImage.seq
}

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
      stream.ackRecoveryAwaitedBytes > 0 ||
      stream.recoveryRepeatTimer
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
      const carriesHistory = linkHasRoomForHistory(stream)
      const takeImage = () =>
        serializeBudgetedRequestedSnapshot(
          runtime.parts.screens,
          stream.ptyId,
          carriesHistory ? TERMINAL_MULTIPLEX_RECOVERY_SCROLLBACK_ROWS : 0
        )
      let serialized = await takeImage()
      if (isOlderThanAnswer(stream, serialized?.seq, numbering)) {
        // The viewer drops output that the answer shows, so an older image now would lose it.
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
      const shown = stream.recoveryImage
      if (
        shown &&
        (shown !== imageBefore || (shown.isFirst && !stream.ackRecoveryHistoryOwed)) &&
        shown.numbering === numbering &&
        (serialized.seq ?? shown.seq) < shown.seq
      ) {
        // The viewer asked for a newer image meanwhile, or its first one was ahead. What that shows is no longer queued.
        stream.ackPendingOutputOverflowed =
          stream.ackRecoveryImageOutdated || holdOutputLostAfterSnapshot(state, stream, shown.seq)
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
            ? serialized.pendingEscapeTailAnsi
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
      let escapeTail = serialized.pendingEscapeTailAnsi
      if (typeof serialized.seq === 'number') {
        const snapshotSeq = serialized.seq
        noteSentImage(state, stream, {
          seq: snapshotSeq,
          pendingEscapeTailAnsi: escapeTail,
          numbering
        })
        escapeTail = dropQueuedOutputShownBySnapshot(state, stream, snapshotSeq)
        losesOutput = holdOutputLostAfterSnapshot(state, stream, snapshotSeq)
      }
      stream.ackPendingOutputOverflowed = stream.ackRecoveryImageOutdated || losesOutput
      stream.ackRecoveryHistoryOwed = !carriesHistory
      replaySnapshotCoveredQueries(state, stream, [], serialized.seq, escapeTail)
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
