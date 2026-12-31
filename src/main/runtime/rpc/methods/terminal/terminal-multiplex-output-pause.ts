import type { TerminalMultiplexConnection } from './terminal-multiplex-connection'
import { releaseAckPendingHoldbackIfDrained } from './terminal-multiplex-ack-window'
import { notePausedOutputDropped } from './terminal-multiplex-paused-output-drop'
import { isBehindSentOutput, settleOutput } from './terminal-multiplex-recovery-image'
import { answerUndeliveredYieldedQueries } from './terminal-multiplex-yielded-queries'
import type { TerminalMultiplexStream } from './terminal-stream-types'

/** Drops what is queued; the viewer restores it when it shows the pane, unless it still waits for an image. */
export function beginOutputPause(
  state: TerminalMultiplexConnection,
  stream: TerminalMultiplexStream
): void {
  // Why: main yielded these batched bytes' query replies to this view at ingestion, so deliver them rather than drop them.
  stream.outputBatcher.flush()
  stream.outputPaused = true
  stream.canDrainSnapshotOutput = false
  stream.pausedOutputDropNoticeSent = false
  const discardsQueuedOutput =
    stream.ackPendingOutput.length > 0 || stream.ackPendingOutputOverflowed
  stream.ackPendingOutput = []
  stream.ackPendingOutputBytes = 0
  stream.ackPendingOutputOverflowed = false
  stream.ackRecoveryImageOutdated ||= stream.readsCoveredOutput
  // Resumed output starts a new backlog; a stale label would seed slow rate samples.
  stream.ackOutputWaited = false
  releaseAckPendingHoldbackIfDrained(state, stream)
  answerUndeliveredYieldedQueries(state.runtime, stream)
  if (discardsQueuedOutput) {
    notePausedOutputDropped(state, stream)
  }
}

export function endOutputPause(
  state: TerminalMultiplexConnection,
  stream: TerminalMultiplexStream
): void {
  stream.outputPaused = false
  if (!stream.readsCoveredOutput) {
    return
  }
  // Nothing may be in flight that would bring along what the pause held back.
  stream.ackPendingOutputOverflowed ||= stream.owesImage === true
  if (stream.ackPendingOutputOverflowed || stream.ackPendingOutput.length > 0) {
    state.flushAckPendingOutput(stream)
  }
}

export function dropPausedOutput(
  state: TerminalMultiplexConnection,
  stream: TerminalMultiplexStream,
  seq: number | undefined
): void {
  if (stream.pendingOutput.length === 0) {
    // What waits for an image is older, and still goes out if the pause ends first.
    settleOutput(stream, seq)
  }
  notePausedOutputDropped(state, stream)
}

/** A pause since the recovery image was begun dropped output that it does not show. */
export function missesPausedOutput(
  stream: TerminalMultiplexStream,
  numbering: number,
  image: { seq?: number }
): boolean {
  return stream.ackRecoveryImageOutdated && isBehindSentOutput(stream, numbering, image)
}
