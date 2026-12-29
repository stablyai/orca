import type { TerminalOutputFrameChunk } from '../../terminal/terminal-output-frame-chunks'
import type { TerminalMultiplexConnection } from './terminal-multiplex-connection'
import type { TerminalMultiplexStream } from './terminal-stream-types'
import { releaseAckPendingHoldbackIfDrained } from './terminal-multiplex-ack-window'
import {
  cutFrameAtSnapshot,
  markYieldedQueriesDiscardedInFrames,
  outputGapFrame,
  replaySnapshotCoveredQueries
} from './terminal-multiplex-yielded-queries'

/** The last recovery image sent; a daemon's image can show output that has yet to reach this process. */
export type SentRecoveryImage = {
  seq: number
  pendingEscapeTailAnsi?: string
  /** The numbering `seq` was taken in, read before the image was asked for. */
  numbering: number
}

/** The part of newly arrived output that the last recovery image does not show, or null when it shows all of it. */
export function takeOutputAfterRecoveryImage(
  connection: TerminalMultiplexConnection,
  stream: TerminalMultiplexStream,
  frame: TerminalOutputFrameChunk
): TerminalOutputFrameChunk | null {
  const image = stream.recoveryImage
  if (!image || typeof frame.seq !== 'number' || frame.seq - frame.displayLength >= image.seq) {
    return frame
  }
  if (
    image.numbering !== connection.runtime.parts.output.outputSequences.numberingOf(stream.ptyId)
  ) {
    // New output now has the numbers of output that never arrived. The viewer skips those too, until a new image.
    stream.recoveryImage = null
    stream.ackPendingOutputOverflowed = true
    stream.ackRecoveryImageOutdated = true
    void connection.sendAckRecoverySnapshot(stream)
    return frame
  }
  const isShown = frame.seq <= image.seq
  if (isShown) {
    markYieldedQueriesDiscardedInFrames(stream, [frame])
  }
  const rest = isShown ? null : cutFrameAtSnapshot(stream, frame, image.seq)
  if (rest !== frame) {
    // The viewer has shown nothing past the image yet, so its parser still holds the image's escape tail.
    replaySnapshotCoveredQueries(connection, stream, [], image.seq, image.pendingEscapeTailAnsi)
  }
  return rest
}

/** Output still queued that a snapshot already shows would be drawn twice, or dropped by the viewer with its queries. */
export function dropQueuedOutputShownBySnapshot(
  connection: TerminalMultiplexConnection,
  stream: TerminalMultiplexStream,
  snapshotSeq: number
): void {
  const isCovered = (chunk: TerminalOutputFrameChunk): boolean =>
    typeof chunk.seq === 'number' && chunk.seq <= snapshotSeq
  markYieldedQueriesDiscardedInFrames(stream, stream.ackPendingOutput.filter(isCovered))
  const retained = stream.ackPendingOutput
    .filter((chunk) => !isCovered(chunk))
    .map((chunk) => cutFrameAtSnapshot(stream, chunk, snapshotSeq))
  stream.ackPendingOutput = retained
  stream.ackPendingOutputBytes = retained.reduce(
    (total, chunk) => total + chunk.bytes.byteLength,
    0
  )
  releaseAckPendingHoldbackIfDrained(connection, stream)
}

/** Marks output dropped that is newer than the image just sent. Returns how far output is shown or gone. */
export function noteOutputLostAfterSnapshot(
  stream: TerminalMultiplexStream,
  snapshotSeq: number
): number {
  const lostThrough = stream.droppedThroughSeq
  stream.droppedThroughSeq = 0
  if (lostThrough <= snapshotSeq) {
    return snapshotSeq
  }
  stream.ackPendingOutput.unshift(outputGapFrame(lostThrough))
  return lostThrough
}
