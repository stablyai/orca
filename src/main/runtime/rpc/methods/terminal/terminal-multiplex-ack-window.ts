import {
  TERMINAL_MULTIPLEX_ACK_BATCH_BYTES,
  TERMINAL_MULTIPLEX_PENDING_MAX_BYTES,
  TERMINAL_MULTIPLEX_ACK_STREAM_MAX_WINDOW_BYTES,
  TERMINAL_MULTIPLEX_ACK_TOTAL_MAX_WINDOW_BYTES
} from '../../../../../shared/terminal/stream/terminal-multiplex-flow-control'
import type { TerminalMultiplexConnectionBase } from './terminal-multiplex-connection'
import type { TerminalMultiplexStream } from './terminal-stream-types'
import { PACED_WINDOW_MIN_BYTES } from './terminal-multiplex-link-estimate'

type AckWindowConnection = Pick<
  TerminalMultiplexConnectionBase,
  | 'ackTotalInFlightBytes'
  | 'ackRecoveryFenceBytes'
  | 'ackTotalWindowBytes'
  | 'ackTotalHoldbackBytes'
  | 'ackPacedTurn'
  | 'ackPacedTurnPassedBytes'
  | 'linkEstimate'
>

// Large enough for a keystroke's echo or a prompt redraw, small beside a flood's chunks.
const PACED_ECHO_MAX_BYTES = 4 * 1024

/** The opt-in is on and the link currently measures slow; otherwise every rule here is the legacy one. */
export function isAckPacingActive(connection: Pick<AckWindowConnection, 'linkEstimate'>): boolean {
  return connection.linkEstimate.enabled && connection.linkEstimate.steadyWindowBytes() !== null
}

export function ackWindowAdmits(
  connection: AckWindowConnection,
  stream: TerminalMultiplexStream,
  bytes: number
): boolean {
  if (
    stream.ackInFlightBytes + bytes > stream.ackWindowBytes ||
    connection.ackTotalInFlightBytes + bytes > connection.ackTotalWindowBytes
  ) {
    return false
  }
  if (!connection.linkEstimate.enabled) {
    return true
  }
  // Decided once here and reused by the send, so a probe starting in between cannot mislabel the sample.
  stream.ackAdmittedPacedWindowBytes = connection.linkEstimate.pacedWindowBytes()
  const paced = stream.ackAdmittedPacedWindowBytes
  const turn = connection.ackPacedTurn
  if (
    paced === null ||
    (turn &&
      (turn.outputPaused || turn.ackPendingOutputOverflowed || turn.ackPendingOutput.length === 0))
  ) {
    connection.ackPacedTurn = null
  }
  // Echoes pass a waiting chunk. The cap stops a flood of small chunks from starving it.
  if (
    connection.ackPacedTurn &&
    connection.ackPacedTurn !== stream &&
    (bytes > PACED_ECHO_MAX_BYTES ||
      connection.ackPacedTurnPassedBytes + bytes > PACED_WINDOW_MIN_BYTES)
  ) {
    return false
  }
  // One chunk on a drained connection also lets a zero-window RTT probe progress.
  if (
    paced === null ||
    connection.ackTotalInFlightBytes === 0 ||
    connection.ackTotalInFlightBytes + bytes <= paced
  ) {
    return true
  }
  if (!connection.ackPacedTurn) {
    // Keep this turn until its chunk fits; siblings must not consume each ACK's headroom.
    connection.ackPacedTurn = stream
    connection.ackPacedTurnPassedBytes = 0
  }
  return false
}

/** Records the send for the link estimate; a paced sample is one whose queue our own window bounded. */
export function noteAckGatedSend(
  connection: AckWindowConnection,
  stream: TerminalMultiplexStream,
  bytes: number,
  backlogged: boolean
): void {
  const paced = stream.ackAdmittedPacedWindowBytes
  connection.linkEstimate.noteSent(stream, bytes, {
    backlogged,
    paced:
      paced !== null && connection.ackTotalInFlightBytes <= Math.max(paced, PACED_WINDOW_MIN_BYTES),
    connectionInFlightBytes: connection.ackTotalInFlightBytes
  })
}

// Bytes pacing keeps off the wire wait here instead, so overflow fires no earlier than on legacy windows.
export function ackPendingOutputBudgetBytes(
  connection: AckWindowConnection,
  stream: TerminalMultiplexStream
): number {
  const held = stream.ackPendingHoldbackBytes
  // Bytes already held keep their room when pacing stops, until the queue drains.
  if (held === 0 && !isAckPacingActive(connection)) {
    return TERMINAL_MULTIPLEX_PENDING_MAX_BYTES
  }
  // Legacy would have put these bytes on the wire, within the stream and connection windows.
  const streamRoom = stream.ackWindowBytes - stream.ackInFlightBytes
  const connectionRoom =
    connection.ackTotalWindowBytes -
    connection.ackTotalInFlightBytes -
    (connection.ackTotalHoldbackBytes - held)
  return TERMINAL_MULTIPLEX_PENDING_MAX_BYTES + Math.max(held, Math.min(streamRoom, connectionRoom))
}

/** Call after the pending queue changes: only bytes above the legacy cap use the shared budget. */
export function settleAckPendingOutput(
  connection: AckWindowConnection,
  stream: TerminalMultiplexStream
): void {
  if (stream.ackPendingOutput.length === 0 && connection.ackPacedTurn === stream) {
    connection.ackPacedTurn = null
  }
  const held = Math.max(0, stream.ackPendingOutputBytes - TERMINAL_MULTIPLEX_PENDING_MAX_BYTES)
  connection.ackTotalHoldbackBytes += held - stream.ackPendingHoldbackBytes
  stream.ackPendingHoldbackBytes = held
}

export function chargeAckWindow(
  connection: AckWindowConnection,
  stream: TerminalMultiplexStream,
  bytes: number
): void {
  if (connection.ackPacedTurn === stream) {
    connection.ackPacedTurn = null
  } else if (connection.ackPacedTurn) {
    connection.ackPacedTurnPassedBytes += bytes
  }
  stream.ackInFlightBytes += bytes
  connection.ackTotalInFlightBytes += bytes
}

/** Returns the bytes the ack actually released; windows grow by them up to their caps. */
export function creditAckWindow(
  connection: AckWindowConnection,
  stream: TerminalMultiplexStream,
  bytes: number
): number {
  const acknowledged = Math.min(stream.ackInFlightBytes, bytes)
  stream.ackWindowBytes = Math.min(
    TERMINAL_MULTIPLEX_ACK_STREAM_MAX_WINDOW_BYTES,
    stream.ackWindowBytes + acknowledged
  )
  connection.ackTotalWindowBytes = Math.min(
    TERMINAL_MULTIPLEX_ACK_TOTAL_MAX_WINDOW_BYTES,
    connection.ackTotalWindowBytes + acknowledged
  )
  stream.ackInFlightBytes -= acknowledged
  stream.ackRecoveryAwaitedBytes = Math.max(0, stream.ackRecoveryAwaitedBytes - acknowledged)
  // Per-stream ACKs are FIFO, so the oldest acknowledged bytes settle the fence first.
  const fenced = Math.min(stream.ackRecoveryFenceBytes, acknowledged)
  stream.ackRecoveryFenceBytes -= fenced
  connection.ackRecoveryFenceBytes -= fenced
  connection.ackTotalInFlightBytes = Math.max(0, connection.ackTotalInFlightBytes - acknowledged)
  return acknowledged
}

export function releaseAckWindow(
  connection: AckWindowConnection,
  stream: TerminalMultiplexStream
): void {
  if (connection.ackPacedTurn === stream) {
    connection.ackPacedTurn = null
  }
  connection.ackTotalInFlightBytes = Math.max(
    0,
    connection.ackTotalInFlightBytes - stream.ackInFlightBytes
  )
  stream.ackInFlightBytes = 0
  stream.ackRecoveryAwaitedBytes = 0
  // Released bytes will never be acknowledged; only this stream's pre-image share leaves the fence.
  connection.ackRecoveryFenceBytes -= stream.ackRecoveryFenceBytes
  stream.ackRecoveryFenceBytes = 0
}

// Snapshots bypass ACK windows; restore history only after link drain so sustained floods cannot outrun intake.
export function ackLinkHasRoomForHistory(
  connection: AckWindowConnection,
  stream: TerminalMultiplexStream
): boolean {
  return (
    stream.ackInFlightBytes <= TERMINAL_MULTIPLEX_ACK_BATCH_BYTES &&
    connection.ackTotalInFlightBytes <= TERMINAL_MULTIPLEX_ACK_BATCH_BYTES &&
    // A sibling pane's paced output still occupies the shared link.
    (connection.ackTotalInFlightBytes === 0 || !isAckPacingActive(connection))
  )
}
