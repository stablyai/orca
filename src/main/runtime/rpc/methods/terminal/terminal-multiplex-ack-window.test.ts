import { expect, it } from 'vitest'
import {
  ackLinkHasRoomForHistory,
  ackPendingOutputBudgetBytes,
  ackRecoveryAwaited,
  ackWindowAdmits,
  chargeAckWindow,
  creditAckWindow,
  fenceAckRecovery,
  releaseAckPendingHoldbackIfDrained,
  releaseAckWindow
} from './terminal-multiplex-ack-window'
import { TerminalMultiplexLinkEstimate } from './terminal-multiplex-link-estimate'
import type { TerminalMultiplexStream } from './terminal-stream-types'
import type { TerminalMultiplexConnection } from './terminal-multiplex-connection'
import { installMultiplexFrameDelivery } from './terminal-multiplex-frame-delivery'
import { installMultiplexFlowControl } from './terminal-multiplex-flow-control'
import {
  decodeTerminalStreamFrame,
  TerminalStreamOpcode
} from '../../../../../shared/terminal/stream/terminal-stream-protocol'

function stream(): TerminalMultiplexStream {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: these fields cover ACK delivery/accounting; other stream services are unused.
  return {
    ackPendingOutput: [],
    yieldedQueries: [],
    ackOutput: true,
    ackWindowBytes: 2097152,
    ackInFlightBytes: 0,
    ackRecoveryFenceBytes: 0,
    ackPendingOutputBytes: 0,
    ackPendingHoldbackBytes: 0,
    ackAdmittedPacedWindowBytes: null
  } as unknown as TerminalMultiplexStream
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
  const pacing: Pick<TerminalMultiplexConnection, 'ackPacedTurn'> = { ackPacedTurn: null }
  return {
    ...pacing,
    ackTotalInFlightBytes: 0,
    ackRecoveryFenceBytes: 0,
    ackTotalWindowBytes: 8388608,
    ackTotalHoldbackBytes: 0,
    linkEstimate,
    tick: () => (now += 200),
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

it('accumulates shared headroom for a pending large chunk while smaller output keeps arriving', () => {
  const small = stream()
  small.streamId = 1
  const large = stream()
  large.streamId = 2
  const received: Uint8Array[] = []
  const measured = slowConnection()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: installers fill the delivery/drain methods; snapshots and other runtime services are not used.
  const connection = {
    ...measured,
    streams: new Map([
      [1, small],
      [2, large]
    ]),
    closed: false,
    cursor: 1,
    ackFlushCursorStreamId: null,
    sendBinary: (bytes: Uint8Array) => {
      const frame = decodeTerminalStreamFrame(bytes)!
      if (frame.streamId === 2) {
        received.push(frame.payload)
      }
      return true
    }
  } as unknown as TerminalMultiplexConnection
  installMultiplexFrameDelivery(connection)
  installMultiplexFlowControl(connection)
  const smallChunk = { bytes: new Uint8Array(4096), displayLength: 4096 }
  const largeChunk = { bytes: new Uint8Array(49152), displayLength: 49152 }
  for (let i = 0; i < 16; i += 1) {
    connection.queueOrSendOutput(small, smallChunk)
  }
  connection.queueOrSendOutput(large, largeChunk)
  for (let i = 0; i < 12; i += 1) {
    measured.tick()
    connection.acknowledgeOutput(small, 4096)
    connection.queueOrSendOutput(small, smallChunk)
  }
  expect(received.map((bytes) => bytes.byteLength)).toEqual([49152])
  expect(connection.ackTotalInFlightBytes).toBe(65536)
  expect(small.ackInFlightBytes).toBe(16384)
  expect(large.ackInFlightBytes).toBe(49152)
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

it('fences recovery images on every stream output sent before the image, not later sends or releases', () => {
  const connection = slowConnection()
  const sender = stream()
  const other = stream()
  const blocked = stream()
  const later = stream()
  chargeAckWindow(connection, sender, 49152)
  chargeAckWindow(connection, other, 16384)
  fenceAckRecovery(connection, [sender, other, blocked, later])
  expect(ackRecoveryAwaited(connection)).toBe(true)
  creditAckWindow(connection, sender, 49152)
  chargeAckWindow(connection, later, 49152)
  releaseAckWindow(connection, later)
  chargeAckWindow(connection, sender, 49152)
  creditAckWindow(connection, sender, 49152)
  expect(ackRecoveryAwaited(connection)).toBe(true)
  creditAckWindow(connection, other, 8192)
  expect(ackRecoveryAwaited(connection)).toBe(true)
  releaseAckWindow(connection, other)
  expect(ackRecoveryAwaited(connection)).toBe(false)
})

it('publishes one recovery image per fence when overflowed panes serialize concurrently', async () => {
  const sender = stream()
  sender.streamId = 1
  const [first, second] = [2, 3].map((streamId) => {
    const overflowed = stream()
    overflowed.streamId = streamId
    overflowed.ptyId = `pty-${streamId}`
    overflowed.ackPendingOutputOverflowed = true
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: recovery only flushes the batcher.
    overflowed.outputBatcher = {
      flush: () => {}
    } as unknown as TerminalMultiplexStream['outputBatcher']
    return overflowed
  })
  const serializations: ((value: { data: string; cols: number; rows: number }) => void)[] = []
  const published: number[] = []
  const measured = slowConnection()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: installers fill delivery/drain; the runtime supplies only snapshot serialization.
  const connection = {
    ...measured,
    ackRecoveryFenceBytes: 0,
    streams: new Map([
      [1, sender],
      [2, first!],
      [3, second!]
    ]),
    closed: false,
    cursor: 1,
    ackFlushCursorStreamId: null,
    runtime: {
      parts: {
        views: { getMobileDisplayMode: () => 'desktop' },
        output: { isMode2031Subscribed: () => false },
        screens: {
          serializeAuthoritativeTerminalBuffer: () =>
            new Promise((resolve) => serializations.push(resolve))
        }
      }
    },
    sendBinary: (bytes: Uint8Array) => {
      const frame = decodeTerminalStreamFrame(bytes)!
      if (frame.opcode === TerminalStreamOpcode.SnapshotEnd) {
        published.push(frame.streamId)
      }
      return true
    }
  } as unknown as TerminalMultiplexConnection
  installMultiplexFrameDelivery(connection)
  installMultiplexFlowControl(connection)
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0))
  const image = { data: 'screen', cols: 80, rows: 24 }
  chargeAckWindow(connection, sender, 49152)
  void connection.sendAckRecoverySnapshot(first!)
  void connection.sendAckRecoverySnapshot(second!)
  expect(serializations).toHaveLength(2)
  serializations[0]!(image)
  await settle()
  serializations[1]!(image)
  await settle()
  expect(published).toEqual([2])
  expect(second!.ackPendingOutputOverflowed).toBe(true)
  connection.acknowledgeOutput(sender, 49152)
  await settle()
  expect(serializations).toHaveLength(4)
  serializations[2]!(image)
  serializations[3]!(image)
  await settle()
  expect(published).toEqual([2, 2, 3])
})
