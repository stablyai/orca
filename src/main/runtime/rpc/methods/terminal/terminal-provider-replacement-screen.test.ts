import { expect, it, vi } from 'vitest'
import { TerminalStreamOpcode } from '../../../../../shared/terminal/stream/terminal-stream-protocol'
import { RuntimeTerminalStreamConsumers } from '../../../terminal/output/runtime-terminal-stream-consumers'
import type { TerminalMultiplexConnection } from './terminal-multiplex-connection'
import { initializeMultiplexStream } from './terminal-multiplex-stream-initialization'
import { sendProviderReplacementScreen } from './terminal-provider-replacement-screen'

it('publishes a complete replacement frame before returning to live delivery', () => {
  const frames = vi.fn()
  expect(
    sendProviderReplacementScreen(frames, { data: 'restored', cols: 80, rows: 24, seq: 10 }, 'auto')
  ).toBe(true)
  expect(frames.mock.calls.map(([opcode]) => opcode)).toEqual([
    TerminalStreamOpcode.SnapshotStart,
    TerminalStreamOpcode.SnapshotChunk,
    TerminalStreamOpcode.SnapshotEnd
  ])
  expect(new TextDecoder().decode(frames.mock.calls[1]?.[1])).toBe('restored')
})

it('does not start an oversized replacement or pretend a refused frame was sent', () => {
  const frames = vi.fn()
  expect(
    sendProviderReplacementScreen(
      frames,
      { data: 'x'.repeat(2 * 1024 * 1024 + 1), cols: 80, rows: 24, seq: 10 },
      'auto'
    )
  ).toBe(false)
  expect(frames).not.toHaveBeenCalled()
  frames.mockReturnValue(false)
  expect(
    sendProviderReplacementScreen(frames, { data: 'restored', cols: 80, rows: 24, seq: 10 }, 'auto')
  ).toBe(false)
  expect(frames).toHaveBeenCalledOnce()
})

it('replaces an already subscribed phone screen before sending live output and drops covered held bytes', async () => {
  const consumers = new RuntimeTerminalStreamConsumers()
  const ptyId = 'fixture@@rex-phone'
  const frames: number[] = []
  const terminal = 'term_fixture'
  const request = { streamId: 3, terminal, client: { id: 'phone', type: 'mobile' as const } }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the test runs only the multiplex initialization and live output path.
  const state = {
    closed: false,
    connectionId: 'fixture-connection',
    ackTotalHoldbackBytes: 100,
    streams: new Map(),
    runtime: {
      registerRemoteTerminalViewSubscriber: () => () => {},
      handleMobileSubscribe: async () => {},
      getMobileDisplayMode: () => 'auto',
      subscribeToTerminalData: consumers.subscribe.bind(consumers),
      subscribeToPtyReplacementScreen: consumers.subscribeToReplacementScreen.bind(consumers)
    },
    registerBinaryStreamHandler: () => () => {},
    sendFrame: (_id: number, opcode: number) => {
      frames.push(opcode)
      return true
    },
    queueOrSendOutput: () => {
      frames.push(TerminalStreamOpcode.Output)
    }
  } as unknown as TerminalMultiplexConnection
  const stream = await initializeMultiplexStream(state, request, ptyId, () => {})
  if (!stream) {
    throw new Error('Expected a mobile stream')
  }
  try {
    stream.buffering = false
    stream.ackPendingOutput = [{ bytes: new Uint8Array([1]), seq: 9, displayLength: 1 }]
    stream.ackPendingOutputBytes = 1
    stream.ackPendingHoldbackBytes = 100
    consumers.publishReplacementScreen(ptyId, {
      data: 'recovered-screen',
      cols: 80,
      rows: 24,
      seq: 12
    })
    consumers.publish(ptyId, 'uncovered-tail', () => ({ seq: 26, rawLength: 14 }))
    stream.outputBatcher.flush()
    expect(frames).toEqual([
      TerminalStreamOpcode.SnapshotStart,
      TerminalStreamOpcode.SnapshotChunk,
      TerminalStreamOpcode.SnapshotEnd,
      TerminalStreamOpcode.Output
    ])
    expect(stream.ackPendingOutput).toEqual([])
    expect(stream.ackPendingOutputBytes).toBe(0)
    expect(stream.ackPendingHoldbackBytes).toBe(0)
    expect(state.ackTotalHoldbackBytes).toBe(0)
  } finally {
    stream.unsubscribeData()
    stream.outputBatcher.dispose()
  }
})
