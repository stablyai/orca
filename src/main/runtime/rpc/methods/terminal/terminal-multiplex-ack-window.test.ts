import { expect, it } from 'vitest'
import {
  ackLinkHasRoomForHistory,
  ackPendingOutputBudgetBytes,
  ackWindowAdmits,
  chargeAckWindow,
  creditAckWindow,
  releaseAckPendingHoldbackIfDrained
} from './terminal-multiplex-ack-window'
import { TerminalMultiplexLinkEstimate } from './terminal-multiplex-link-estimate'
import type { TerminalMultiplexStream } from './terminal-stream-types'

function stream(): TerminalMultiplexStream {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: ACK accounting reads only these fields; the estimator uses stream identity.
  return {
    ackWindowBytes: 2097152,
    ackInFlightBytes: 0,
    ackRecoveryAwaitedBytes: 0,
    ackPendingOutputBytes: 0,
    ackPendingHoldbackBytes: 0,
    ackAdmittedPacedWindowBytes: null
  } as TerminalMultiplexStream
}

function slowConnection() {
  let now = 0
  const linkEstimate = new TerminalMultiplexLinkEstimate(() => now, true)
  const sender = stream()
  for (let i = 0; i < 16; i += 1) {
    linkEstimate.noteSent(sender, 4096, {
      backlogged: true,
      paced: false,
      connectionInFlightBytes: 0
    })
    now += 200
    linkEstimate.noteAcknowledged(sender, 4096)
  }
  return {
    ackTotalInFlightBytes: 0,
    ackTotalWindowBytes: 8388608,
    ackTotalHoldbackBytes: 0,
    linkEstimate,
    runtime: { isTerminalAlternateScreen: () => false },
    advance: () => (now += 10001)
  }
}

it('shares a slow-link budget across normal-screen panes, including the one-chunk probe exception', () => {
  const connection = slowConnection()
  const first = stream()
  const second = stream()
  const third = stream()
  expect(ackWindowAdmits(connection, first, 32768)).toBe(true)
  chargeAckWindow(connection, first, 32768)
  expect(ackWindowAdmits(connection, second, 32768)).toBe(true)
  chargeAckWindow(connection, second, 32768)
  expect(ackWindowAdmits(connection, third, 1)).toBe(false)
  expect(ackLinkHasRoomForHistory(connection, third)).toBe(false)
  creditAckWindow(connection, first, 32768)
  creditAckWindow(connection, second, 32768)
  expect(ackLinkHasRoomForHistory(connection, third)).toBe(true)

  connection.advance()
  expect(ackWindowAdmits(connection, first, 49152)).toBe(true)
  chargeAckWindow(connection, first, 49152)
  expect(ackWindowAdmits(connection, second, 1)).toBe(false)
  creditAckWindow(connection, first, 49152)
  expect(ackWindowAdmits(connection, second, 49152)).toBe(true)
})

it('bounds retained normal-screen output by the connection budget and returns drained headroom', () => {
  const connection = slowConnection()
  connection.ackTotalWindowBytes = 2097152
  const first = stream()
  const second = stream()
  expect(ackPendingOutputBudgetBytes(connection, first)).toBe(2293760)
  expect(ackPendingOutputBudgetBytes(connection, second)).toBe(327680)
  expect(connection.ackTotalHoldbackBytes).toBe(2097152)
  releaseAckPendingHoldbackIfDrained(connection, first)
  expect(connection.ackTotalHoldbackBytes).toBe(65536)
  releaseAckPendingHoldbackIfDrained(connection, second)
  expect(connection.ackTotalHoldbackBytes).toBe(0)
})
