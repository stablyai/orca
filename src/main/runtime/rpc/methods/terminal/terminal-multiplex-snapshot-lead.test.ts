import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { TerminalStreamOpcode } from '../../../../../shared/terminal/stream/terminal-stream-protocol'
import {
  _resetHiddenRendererPtyDeliveryGateForTest,
  markHiddenRendererPty
} from '../../../../ipc/pty/delivery/pty-hidden-delivery-gate'
import { partialRuntimeStore } from '../../../construction/test-context/runtime-store-partial-fixture'
import { OrcaRuntimeService } from '../../../orca-runtime'
import { publishPtyEndpointLoss } from '../../../terminal/pty-endpoint-loss-signal'
import type { TerminalMultiplexConnection } from './terminal-multiplex-connection'
import { publishMultiplexInitialSnapshot } from './terminal-multiplex-initial-snapshot'
import { initializeMultiplexStream } from './terminal-multiplex-stream-initialization'

const PTY_ID = 'pty-lead'
const ATTACHED_AT = 100

function testDouble<T>(value: unknown): T {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: each double defines every member the attach path reads.
  return value as T
}

beforeEach(() => vi.useFakeTimers())
afterEach(() => {
  vi.useRealTimers()
  _resetHiddenRendererPtyDeliveryGateForTest()
})

/** Attaches a view whose snapshot already holds `covered`, none of which has arrived as live output. */
async function attachWithSnapshotAhead(covered: string) {
  const runtime = new OrcaRuntimeService(partialRuntimeStore({ getSettings: () => ({}) }))
  runtime.setPtyController({
    write: () => true,
    kill: () => true,
    getForegroundProcess: async () => null,
    getSize: () => ({ cols: 80, rows: 24 }),
    serializeProviderBuffer: async () => ({
      data: covered,
      cols: 80,
      rows: 24,
      seq: ATTACHED_AT + covered.length,
      source: 'headless'
    })
  })
  markHiddenRendererPty(PTY_ID)
  runtime.parts.screens.synchronizePtyOutputSequenceFromProvider(PTY_ID, {
    value: ATTACHED_AT,
    generation: 'continued'
  })
  vi.spyOn(runtime.parts.records, 'resolveLiveLeafForHandle').mockReturnValue(
    testDouble({ ptyId: PTY_ID })
  )
  vi.spyOn(runtime.parts.queries, 'readTerminal').mockResolvedValue(testDouble({ tail: [] }))

  const received = { snapshot: '', live: '' }
  const decoder = new TextDecoder()
  const connection = testDouble<TerminalMultiplexConnection>({
    runtime,
    connectionId: 'connection-1',
    closed: false,
    streams: new Map(),
    registerBinaryStreamHandler: () => () => {},
    emit: () => {},
    sendFrame: (_streamId: number, opcode: TerminalStreamOpcode, payload?: Uint8Array) => {
      if (opcode === TerminalStreamOpcode.SnapshotChunk) {
        received.snapshot += decoder.decode(payload)
      }
      return true
    },
    queueOrSendOutput: (_stream: unknown, chunk: { bytes: Uint8Array }) => {
      received.live += decoder.decode(chunk.bytes)
    }
  })
  const request = {
    streamId: 1,
    terminal: 'terminal-1',
    client: { type: 'desktop', id: 'desktop-1' }
  } as const
  const stream = await initializeMultiplexStream(connection, request, PTY_ID, () => {})
  if (!stream) {
    throw new Error('stream did not attach')
  }
  await publishMultiplexInitialSnapshot(connection, request, stream)
  expect(received).toEqual({ snapshot: covered, live: '' })
  return {
    print: (data: string, rawLength?: number, transformed?: boolean) =>
      runtime.parts.ingestion.onPtyData(PTY_ID, data, 1, rawLength, transformed),
    gap: (chars: number) => runtime.parts.ingestion.notePtyDataGap(PTY_ID, chars),
    live: (): string => {
      stream.outputBatcher.flush()
      return received.live
    }
  }
}

it('sends each character once when output the snapshot covers arrives after it', async () => {
  const printed = 'one\r\n漢字 two\r\n😀 three\r\nfour\r\n'
  const covered = 'one\r\n漢字 two\r\n😀'
  for (const size of [1, 4, 9, printed.length]) {
    const view = await attachWithSnapshotAhead(covered)
    for (let start = 0; start < printed.length; start += size) {
      view.print(printed.slice(start, start + size))
    }
    expect(view.live()).toBe(' three\r\nfour\r\n')
  }
})

it('still has the viewer answer a query the snapshot covers', async () => {
  const view = await attachWithSnapshotAhead('$ \x1b[6n\x1b[c')
  view.print('$ \x1b[6')
  view.print('n\x1b[c')
  view.print('next')
  expect(view.live()).toBe('\x1b[6n\x1b[cnext')
})

it('replays a query copied out of a gap that ends where the snapshot does', async () => {
  const view = await attachWithSnapshotAhead('one two')
  view.gap(7)
  view.print('\x1b[c', 0, true)
  view.print('next')
  expect(view.live()).toBe('\x1b[cnext')
})

it('sends rewritten output that crosses the snapshot whole, since it cannot be cut', async () => {
  const view = await attachWithSnapshotAhead('one')
  view.print('ONE+two', 9, true)
  expect(JSON.parse(view.live())).toEqual({ data: 'ONE+two', rawLength: 9, transformed: true })
})

it('drops nothing when the stream never reaches the snapshot', async () => {
  const lost = await attachWithSnapshotAhead('one two')
  publishPtyEndpointLoss(PTY_ID)
  lost.print('new')
  expect(lost.live()).toBe('new')

  const stalled = await attachWithSnapshotAhead('one two')
  stalled.print('one')
  expect(stalled.live()).toBe('')
  await vi.advanceTimersByTimeAsync(1_000)
  expect(stalled.live()).toBe('one')
})
