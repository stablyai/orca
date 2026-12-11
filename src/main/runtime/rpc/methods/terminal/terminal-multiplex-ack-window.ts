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
  | 'linkEstimate'
>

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
    connection.ackPacedTurn = null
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
  if (connection.ackPacedTurn && connection.ackPacedTurn !== stream) {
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
  // Keep this turn until its chunk fits; smaller siblings must not consume each ACK's headroom.
  connection.ackPacedTurn = stream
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

// Bytes pacing keeps off the wire wait here instead, so in steady state overflow fires no earlier than on legacy windows.
export function ackPendingOutputBudgetBytes(
  connection: AckWindowConnection,
  stream: TerminalMultiplexStream
): number {
  if (!connection.linkEstimate.enabled) {
    return TERMINAL_MULTIPLEX_PENDING_MAX_BYTES
  }
  // The steady window, not a probe's zero, sizes the grant.
  const steady = connection.linkEstimate.steadyWindowBytes()
  if (steady !== null) {
    // Legacy would have put these bytes on the wire, which the connection window also caps.
    const othersHeld = connection.ackTotalHoldbackBytes - stream.ackPendingHoldbackBytes
    const available = Math.max(
      0,
      connection.ackTotalWindowBytes - connection.ackTotalInFlightBytes - othersHeld
    )
    setAckPendingHoldback(
      connection,
      stream,
      Math.max(
        stream.ackPendingHoldbackBytes,
        Math.min(Math.max(0, stream.ackWindowBytes - steady), available)
      )
    )
  }
  return TERMINAL_MULTIPLEX_PENDING_MAX_BYTES + stream.ackPendingHoldbackBytes
}

function setAckPendingHoldback(
  connection: AckWindowConnection,
  stream: TerminalMultiplexStream,
  bytes: number
): void {
  connection.ackTotalHoldbackBytes += bytes - stream.ackPendingHoldbackBytes
  stream.ackPendingHoldbackBytes = bytes
}

/** Once the queue is back within the legacy cap (drained, paused or detached), its headroom returns to the connection. */
export function releaseAckPendingHoldbackIfDrained(
  connection: AckWindowConnection,
  stream: TerminalMultiplexStream
): void {
  if (stream.ackPendingOutput.length === 0 && connection.ackPacedTurn === stream) {
    connection.ackPacedTurn = null
  }
  if (
    stream.ackPendingHoldbackBytes > 0 &&
    stream.ackPendingOutputBytes <= TERMINAL_MULTIPLEX_PENDING_MAX_BYTES
  ) {
    setAckPendingHoldback(connection, stream, 0)
  }
}

export function chargeAckWindow(
  connection: AckWindowConnection,
  stream: TerminalMultiplexStream,
  bytes: number
): void {
  if (connection.ackPacedTurn === stream) {
    connection.ackPacedTurn = null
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
  // Released bytes will never be acknowledged; only this stream's pre-image share leaves the fence.
  connection.ackRecoveryFenceBytes -= stream.ackRecoveryFenceBytes
  stream.ackRecoveryFenceBytes = 0
}

/** Images bypass ACK windows; the next waits until every stream's output ahead of this one settles. Runs once per image. */
export function fenceAckRecovery(
  connection: AckWindowConnection,
  streams: Iterable<TerminalMultiplexStream>
): void {
  let fenced = 0
  for (const stream of streams) {
    stream.ackRecoveryFenceBytes = stream.ackInFlightBytes
    fenced += stream.ackInFlightBytes
  }
  connection.ackRecoveryFenceBytes = fenced
}

export function ackRecoveryAwaited(connection: AckWindowConnection): boolean {
  return connection.ackRecoveryFenceBytes > 0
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
    (connection.ackTotalInFlightBytes === 0 ||
      !connection.linkEstimate.enabled ||
      connection.linkEstimate.steadyWindowBytes() === null)
  )
}
