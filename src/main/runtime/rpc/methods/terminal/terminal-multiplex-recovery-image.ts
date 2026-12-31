import type { TerminalOutputFrameChunk } from '../../terminal/terminal-output-frame-chunks'
import type { TerminalMultiplexConnection } from './terminal-multiplex-connection'
import type { TerminalMultiplexStream } from './terminal-stream-types'
import {
  cutFrameAtSnapshot,
  markYieldedQueriesDiscardedInFrames,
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
