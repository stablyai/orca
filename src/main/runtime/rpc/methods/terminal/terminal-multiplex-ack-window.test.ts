import { expect, it } from 'vitest'
import { ackWindowAdmits, chargeAckWindow, creditAckWindow } from './terminal-multiplex-ack-window'
import type { TerminalMultiplexConnection } from './terminal-multiplex-connection'
import { installMultiplexFlowControl } from './terminal-multiplex-flow-control'
import { installMultiplexFrameDelivery } from './terminal-multiplex-frame-delivery'
import { TerminalMultiplexLinkEstimate } from './terminal-multiplex-link-estimate'
import type { TerminalMultiplexStream } from './terminal-stream-types'
import {
  decodeTerminalStreamFrame,
  TerminalStreamOpcode
} from '#shared/terminal/stream/terminal-stream-protocol'

const KIB = 1024

function stream(streamId: number): TerminalMultiplexStream {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: these fields cover ACK delivery and recovery; other stream services are unused.
  return {
    streamId,
    ptyId: `pty-${streamId}`,
    ackPendingOutput: [],
    yieldedQueries: [],
    ackOutput: true,
    ackWindowBytes: 512 * KIB,
    ackInFlightBytes: 0,
    ackRecoveryAwaitedBytes: 0,
    ackRecoveryFenceBytes: 0,
    ackRecoveryWaitingSince: null,
    ackPendingOutputBytes: 0,
    ackPendingHoldbackBytes: 0,
    ackAdmittedPacedWindowBytes: null,
    outputBatcher: { flush: () => {} }
  } as unknown as TerminalMultiplexStream
}

/** Real delivery and draining over a link measured at 20 KiB/s with a 200 ms RTT, so the paced window is 64 KiB. */
function connect(paneCount: number, pacing = true) {
  let now = 0
  const linkEstimate = new TerminalMultiplexLinkEstimate(() => now, pacing)
  const measured = stream(0)
  for (let i = 0; i < 16; i += 1) {
    linkEstimate.noteSent(measured, 4 * KIB, {
      backlogged: true,
      paced: false,
      connectionInFlightBytes: 0
    })
    now += 200
    linkEstimate.noteAcknowledged(measured, 4 * KIB)
  }
  const panes = Array.from({ length: paneCount }, (_, index) => stream(index + 1))
  const sent: [streamId: number, bytes: number][] = []
  const images: number[] = []
  const serializing: { ptyId: string; finish: () => void }[] = []
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: installers fill delivery and draining; the runtime supplies only snapshot serialization.
  const state = {
    streams: new Map(panes.map((pane) => [pane.streamId, pane])),
    closed: false,
    cursor: 1,
    ackFlushCursorStreamId: null,
    ackTotalInFlightBytes: 0,
    ackRecoveryFenceBytes: 0,
    ackRecoverySnapshotsInFlight: 0,
    ackTotalWindowBytes: 2048 * KIB,
    ackTotalHoldbackBytes: 0,
    ackPacedTurn: null,
    ackPacedTurnPassedBytes: 0,
    linkEstimate,
    runtime: {
      parts: {
        views: { getMobileDisplayMode: () => 'desktop' },
        output: { isMode2031Subscribed: () => false },
        screens: {
          serializeAuthoritativeTerminalBuffer: (ptyId: string) =>
            new Promise((resolve) =>
              serializing.push({
                ptyId,
                finish: () => resolve({ data: 'screen', cols: 80, rows: 24 })
              })
            )
        }
      }
    },
    sendBinary: (bytes: Uint8Array) => {
      const frame = decodeTerminalStreamFrame(bytes)!
      if (frame.opcode === TerminalStreamOpcode.Output) {
        sent.push([frame.streamId, frame.payload.byteLength])
      } else if (frame.opcode === TerminalStreamOpcode.SnapshotEnd) {
        images.push(frame.streamId)
      }
      return true
    }
  } as unknown as TerminalMultiplexConnection
  installMultiplexFrameDelivery(state)
  installMultiplexFlowControl(state)
  return {
    state,
    panes,
    sent,
    images,
    serializing,
    tick: (ms: number) => (now += ms),
    output: (pane: TerminalMultiplexStream, bytes: number) =>
      state.queueOrSendOutput(pane, { bytes: new Uint8Array(bytes), displayLength: bytes })
  }
}

it('shares the measured window across panes, and one chunk always moves on a drained link', () => {
  const { state, panes, tick } = connect(3)
  const [first, second, third] = panes as [
    TerminalMultiplexStream,
    TerminalMultiplexStream,
    TerminalMultiplexStream
  ]
  chargeAckWindow(state, first, 32 * KIB)
  expect(ackWindowAdmits(state, second, 32 * KIB)).toBe(true)
  chargeAckWindow(state, second, 32 * KIB)
  expect(ackWindowAdmits(state, third, 1)).toBe(false)
  creditAckWindow(state, first, 32 * KIB)
  creditAckWindow(state, second, 32 * KIB)

  // Past ten seconds the window drops to zero to re-measure the RTT.
  tick(10_001)
  expect(ackWindowAdmits(state, first, 48 * KIB)).toBe(true)
  chargeAckWindow(state, first, 48 * KIB)
  expect(ackWindowAdmits(state, second, 1)).toBe(false)
})

it('lets an echo past a waiting 48 KiB chunk whenever there is room', () => {
  const { panes, sent, output } = connect(2)
  const [flooding, typing] = panes as [TerminalMultiplexStream, TerminalMultiplexStream]
  output(flooding, 48 * KIB)
  output(flooding, 48 * KIB)
  output(typing, 1)
  expect(sent).toEqual([
    [1, 48 * KIB],
    [2, 1]
  ])
})

it('does not let a flood of small chunks starve a waiting 48 KiB chunk', () => {
  const { state, panes, sent, output, tick } = connect(2)
  const [large, small] = panes as [TerminalMultiplexStream, TerminalMultiplexStream]
  for (let i = 0; i < 16; i += 1) {
    output(small, 4 * KIB)
  }
  output(large, 48 * KIB)
  for (let i = 0; i < 40; i += 1) {
    output(small, 4 * KIB)
    tick(200)
    state.acknowledgeOutput(small, 4 * KIB)
  }
  expect(sent.filter(([streamId]) => streamId === large.streamId)).toEqual([[1, 48 * KIB]])
})

it('charges the shared budget only for bytes held above 256 KiB, so a quiet pane reserves nothing', () => {
  const { state, panes, output } = connect(3)
  const [sender, held, sibling] = panes as [
    TerminalMultiplexStream,
    TerminalMultiplexStream,
    TerminalMultiplexStream
  ]
  state.ackTotalWindowBytes = 512 * KIB
  output(sender, 64 * KIB)
  for (let i = 0; i < 8; i += 1) {
    output(held, 32 * KIB)
  }
  expect(state.ackTotalHoldbackBytes).toBe(0)
  output(held, 32 * KIB)
  expect(state.ackTotalHoldbackBytes).toBe(32 * KIB)

  // 512 KiB, less 64 KiB in flight and 32 KiB held, stays free for the sibling on top of its own 256 KiB.
  for (let i = 0; i < 21; i += 1) {
    output(sibling, 32 * KIB)
  }
  expect(sibling.ackPendingOutputOverflowed).toBeFalsy()
  output(sibling, 32 * KIB)
  expect(sibling.ackPendingOutputOverflowed).toBe(true)
})

const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

it('serializes one recovery image at a time while pacing, and the longest-waiting pane goes next', async () => {
  const { state, panes, images, serializing, tick } = connect(4)
  const [sender, first, late, early] = panes as [
    TerminalMultiplexStream,
    TerminalMultiplexStream,
    TerminalMultiplexStream,
    TerminalMultiplexStream
  ]
  chargeAckWindow(state, sender, 32 * KIB)
  for (const pane of [first, early, late]) {
    tick(1)
    pane.ackPendingOutputOverflowed = true
    void state.sendAckRecoverySnapshot(pane)
  }
  expect(serializing.map(({ ptyId }) => ptyId)).toEqual(['pty-2'])
  serializing[0]!.finish()
  await settle()
  expect(images).toEqual([2])

  // Output sent after the image, and its ACK, must not open the fence.
  chargeAckWindow(state, late, 16 * KIB)
  state.acknowledgeOutput(late, 16 * KIB)
  expect(serializing).toHaveLength(1)
  state.acknowledgeOutput(sender, 32 * KIB)
  expect(serializing.map(({ ptyId }) => ptyId)).toEqual(['pty-2', 'pty-4'])

  // A pane that closes mid-image hands its turn on.
  state.streams.delete(early.streamId)
  serializing[1]!.finish()
  await settle()
  expect(serializing.map(({ ptyId }) => ptyId)).toEqual(['pty-2', 'pty-4', 'pty-3'])
})

it('recovers each pane on its own when pacing is off', () => {
  const { state, panes, serializing } = connect(3, false)
  const [sender, second, third] = panes as [
    TerminalMultiplexStream,
    TerminalMultiplexStream,
    TerminalMultiplexStream
  ]
  chargeAckWindow(state, sender, 48 * KIB)
  for (const pane of [second, third]) {
    pane.ackPendingOutputOverflowed = true
    void state.sendAckRecoverySnapshot(pane)
  }
  expect(serializing.map(({ ptyId }) => ptyId)).toEqual(['pty-2', 'pty-3'])
})
