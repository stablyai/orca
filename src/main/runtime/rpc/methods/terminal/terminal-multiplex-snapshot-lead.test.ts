import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { TerminalStreamOpcode } from '../../../../../shared/terminal/stream/terminal-stream-protocol'
import {
  _resetHiddenRendererPtyDeliveryGateForTest,
  markHiddenRendererPty
} from '../../../../ipc/pty/delivery/pty-hidden-delivery-gate'
import { partialRuntimeStore } from '../../../construction/test-context/runtime-store-partial-fixture'
import { OrcaRuntimeService } from '../../../orca-runtime'
import { publishPtyEndpointLoss } from '../../../terminal/pty-endpoint-loss-signal'
import type { TerminalOutputFrameChunk } from '../../terminal/terminal-output-frame-chunks'
import type { TerminalMultiplexConnection } from './terminal-multiplex-connection'
import { publishMultiplexInitialSnapshot } from './terminal-multiplex-initial-snapshot'
import { initializeMultiplexStream } from './terminal-multiplex-stream-initialization'
import type { TerminalMultiplexStream } from './terminal-stream-types'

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

/** Attaches views whose snapshot already holds `covered`, of which only `arrived` came before it as live output. */
async function attachWithSnapshotAhead(covered: string, { views = 1, arrived = '' } = {}) {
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
  runtime.synchronizePtyOutputSequenceFromProvider(PTY_ID, {
    value: ATTACHED_AT,
    generation: 'continued'
  })
  vi.spyOn(runtime.parts.records, 'resolveLiveLeafForHandle').mockReturnValue(
    testDouble({ ptyId: PTY_ID })
  )
  vi.spyOn(runtime.parts.queries, 'readTerminal').mockResolvedValue(testDouble({ tail: [] }))

  const attached = Array.from({ length: views }, () => attachView(runtime))
  const streams = await Promise.all(attached.map((view) => view.subscribe()))
  if (arrived) {
    runtime.parts.ingestion.onPtyData(PTY_ID, arrived, 1)
  }
  await Promise.all(attached.map((view) => view.publish()))
  const [view] = attached
  const [stream] = streams
  if (!view || !stream) {
    throw new Error('no view attached')
  }
  expect(view.received).toEqual({ snapshot: covered, live: '' })
  const liveOf = (index: number): string => {
    streams[index]?.outputBatcher.flush()
    return attached[index]?.received.live ?? ''
  }
  return {
    print: (data: string, rawLength?: number, transformed?: boolean) =>
      runtime.parts.ingestion.onPtyData(PTY_ID, data, 1, rawLength, transformed),
    gap: (chars: number) => runtime.parts.ingestion.notePtyDataGap(PTY_ID, chars),
    live: (): string => liveOf(0),
    liveOfAll: (): string[] => attached.map((_view, index) => liveOf(index))
  }
}

let nextConnection = 0

function attachView(runtime: OrcaRuntimeService) {
  const received = { snapshot: '', live: '' }
  const decoder = new TextDecoder()
  const connection = testDouble<TerminalMultiplexConnection>({
    runtime,
    connectionId: `connection-${++nextConnection}`,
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
    queueOrSendOutput: (_stream: unknown, chunk: TerminalOutputFrameChunk) => {
      const text = decoder.decode(chunk.bytes)
      received.live +=
        chunk.opcode === TerminalStreamOpcode.OutputSpan ? JSON.parse(text).data : text
    }
  })
  const request = {
    streamId: 1,
    terminal: 'terminal-1',
    client: { type: 'desktop', id: `desktop-${nextConnection}` }
  } as const
  let stream: TerminalMultiplexStream | null = null
  return {
    received,
    subscribe: async () => {
      stream = await initializeMultiplexStream(connection, request, PTY_ID, () => {})
      return stream
    },
    publish: async () => {
      if (!stream) {
        throw new Error('stream did not attach')
      }
      await publishMultiplexInitialSnapshot(connection, request, stream)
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

// Reply queries, then mode changes, then what a view reacts to without replying.
const EFFECTS = [
  '\x1b[6n\x1b]7501;?\x07\x1b[c\x1b]4;1;?\x07\x1b[?2026$p\x1bP$qm\x1b\\',
  '\x1b[?2031h\x1b[?2031l\x1b[?1004h\x1b[5 q',
  '\x07\x1b]52;c;aGk=\x07\x1b]0;title\x07\x1b]7;file:///tmp\x07\x1b]133;D;0\x07'
]

it('sends every view what the snapshot cannot carry, once and without the text', async () => {
  const painted = ['\x1b[2J\x1b[3;1H$ ', '\x1b[31mred\x1b[0m\r\n', '\x1b[?1049h\x1b[?25l']
  const covered = EFFECTS.map((effects, index) => painted[index] + effects).join('')
  for (const size of [1, 7, covered.length]) {
    const terminal = await attachWithSnapshotAhead(covered, { views: 2 })
    const printed = `${covered}next`
    for (let start = 0; start < printed.length; start += size) {
      terminal.print(printed.slice(start, start + size))
    }
    expect(terminal.liveOfAll()).toEqual([`${EFFECTS.join('')}next`, `${EFFECTS.join('')}next`])
  }
})

it('finishes a sequence that starts before the snapshot or ends after it', async () => {
  const early = await attachWithSnapshotAhead('$ \x1b[c', { arrived: '$ \x1b[' })
  early.print('cnext')
  expect(early.live()).toBe('\x1b[cnext')

  const late = await attachWithSnapshotAhead('one\x1b[?20')
  late.print('one\x1b[?2031lnext')
  expect(late.live()).toBe('\x1b[?2031lnext')
})

it('repeats output it cannot take apart rather than lose an effect', async () => {
  for (const covered of [
    'one\x1bPq#0~\x1b\\',
    'one\x1b_Gi=1,a=q;AAAA\x1b\\',
    'one\x1b]1337;File=:AA==\x07',
    'one\x1bctwo\x1b[c',
    'https://github.com/stablyai/orca/pull/1\r\n'
  ]) {
    const view = await attachWithSnapshotAhead(covered)
    view.print(`${covered}next`)
    expect(view.live()).toBe(`${covered}next`)
  }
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
  expect(view.live()).toBe('ONE+two')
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
