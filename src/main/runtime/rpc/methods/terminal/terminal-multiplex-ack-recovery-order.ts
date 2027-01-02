import {
  isMultiplexStreamAttached,
  type TerminalMultiplexConnection
} from './terminal-multiplex-connection'
import { isAckPacingActive } from './terminal-multiplex-ack-window'
import type { TerminalMultiplexStream } from './terminal-stream-types'

function canRecover(state: TerminalMultiplexConnection, stream: TerminalMultiplexStream): boolean {
  return (
    isMultiplexStreamAttached(state, stream) &&
    !stream.outputPaused &&
    !stream.exitDrainTimer &&
    !stream.ackRecoverySnapshotInFlight &&
    // Images bypass ACK windows, so one per drained window keeps a slow link from queueing them without bound.
    stream.ackRecoveryAwaitedBytes === 0
  )
}

function longestWaiting(state: TerminalMultiplexConnection): TerminalMultiplexStream | null {
  let next: TerminalMultiplexStream | null = null
  let since = Number.POSITIVE_INFINITY
  for (const stream of state.streams.values()) {
    const waitingSince = stream.ackRecoveryWaitingSince
    if (
      waitingSince !== null &&
      waitingSince < since &&
      stream.ackPendingOutputOverflowed &&
      canRecover(state, stream)
    ) {
      next = stream
      since = waitingSince
    }
  }
  return next
}

/** The pane to serialize now that `stream` asks for its image. Only paced panes take turns. */
export function nextAckRecovery(
  state: TerminalMultiplexConnection,
  stream: TerminalMultiplexStream
): TerminalMultiplexStream | null {
  if (!isAckPacingActive(state)) {
    return canRecover(state, stream) ? stream : null
  }
  stream.ackRecoveryWaitingSince ??= state.linkEstimate.now()
  if (state.ackRecoveryFenceBytes > 0 || state.ackRecoverySnapshotsInFlight > 0) {
    return null
  }
  return longestWaiting(state)
}

/** Whether a pane owed its history may ask now without queueing its live output behind another pane's image. */
export function canRequestOwedHistory(
  state: TerminalMultiplexConnection,
  stream: TerminalMultiplexStream
): boolean {
  return (
    stream.ackRecoveryAwaitedBytes === 0 &&
    (!isAckPacingActive(state) ||
      (state.ackRecoveryFenceBytes === 0 &&
        state.ackRecoverySnapshotsInFlight === 0 &&
        longestWaiting(state) === null))
  )
}

/** The pane's next image waits for its own output ahead of this one; while pacing, every pane's does. */
export function fenceAckRecovery(
  state: TerminalMultiplexConnection,
  stream: TerminalMultiplexStream
): void {
  stream.ackRecoveryAwaitedBytes = stream.ackInFlightBytes
  stream.ackRecoveryWaitingSince = null
  if (!isAckPacingActive(state)) {
    return
  }
  let fenced = 0
  for (const sibling of state.streams.values()) {
    sibling.ackRecoveryFenceBytes = sibling.ackInFlightBytes
    fenced += sibling.ackInFlightBytes
  }
  state.ackRecoveryFenceBytes = fenced
}
