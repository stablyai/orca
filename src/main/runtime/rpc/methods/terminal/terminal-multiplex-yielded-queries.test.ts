import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createBellDetector } from '#shared/terminal/output/terminal-bell-detector'
import { TerminalStreamOpcode } from '#shared/terminal/stream/terminal-stream-protocol'
import { HeadlessEmulator } from '../../../../daemon/emulation/headless-emulator'
import {
  _resetHiddenRendererPtyDeliveryGateForTest,
  markHiddenRendererPty
} from '../../../../ipc/pty/delivery/pty-hidden-delivery-gate'
import { partialRuntimeStore } from '../../../construction/test-context/runtime-store-partial-fixture'
import { OrcaRuntimeService } from '../../../orca-runtime'
import type { TerminalOutputFrameChunk } from '../../terminal/terminal-output-frame-chunks'
import type { TerminalMultiplexConnection } from './terminal-multiplex-connection'
import { connectionWithSixBytesOfCredit } from './terminal-multiplex-connection-fixture'
import type { TerminalMultiplexStream } from './terminal-stream-types'
import { publishMultiplexInitialSnapshot } from './terminal-multiplex-initial-snapshot'
import { takeOutputAfterRecoveryImage } from './terminal-multiplex-recovery-image'
import { initializeMultiplexStream } from './terminal-multiplex-stream-initialization'
import { answerUndeliveredYieldedQueries } from './terminal-multiplex-yielded-queries'

const PTY_ID = 'pty-attach'
const NOW = 1_000

function testDouble<T>(value: unknown): T {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: each double defines every member the attach path reads.
  return value as T
}

// Queries expire by age, so the clock stays still.
beforeEach(() => vi.useFakeTimers({ toFake: ['Date'], now: NOW }))
afterEach(() => {
  vi.useRealTimers()
  _resetHiddenRendererPtyDeliveryGateForTest()
})

/** Attaches a sole remote view up to, but not including, its initial snapshot. */
async function attachToHiddenPty() {
  const runtime = new OrcaRuntimeService(partialRuntimeStore({ getSettings: () => ({}) }))
  const hostReplies: string[] = []
  runtime.parts.ptyHost.setPtyController({
    write: (_ptyId, data) => {
      hostReplies.push(data)
      return true
    },
    kill: () => true,
    getForegroundProcess: async () => null,
    getSize: () => ({ cols: 80, rows: 24 })
  })
  markHiddenRendererPty(PTY_ID)
  vi.spyOn(runtime.parts.records, 'resolveLiveLeafForHandle').mockReturnValue(
    testDouble({ ptyId: PTY_ID })
  )
  vi.spyOn(runtime.parts.queries, 'readTerminal').mockResolvedValue(testDouble({ tail: [] }))

  let snapshot = ''
  const live: string[] = []
  const decoder = new TextDecoder()
  const send = (chunk: TerminalOutputFrameChunk) => {
    const text = decoder.decode(chunk.bytes)
    live.push(chunk.opcode ? JSON.parse(text).data : text)
  }
  const connection = testDouble<TerminalMultiplexConnection>({
    runtime,
    connectionId: 'connection-1',
    closed: false,
    streams: new Map(),
    registerBinaryStreamHandler: () => () => {},
    emit: () => {},
    sendFrame: (_streamId: number, opcode: TerminalStreamOpcode, payload?: Uint8Array) => {
      if (opcode === TerminalStreamOpcode.SnapshotChunk) {
        snapshot += decoder.decode(payload)
      }
      return true
    },
    flushAckPendingOutput: (stream: TerminalMultiplexStream) => {
      stream.ackPendingOutput.splice(0).forEach(send)
    },
    queueOrSendOutput: (stream: TerminalMultiplexStream, arrived: TerminalOutputFrameChunk) => {
      const chunk = takeOutputAfterRecoveryImage(connection, stream, arrived)
      if (chunk) {
        send(chunk)
      }
    }
  })
  const request = {
    streamId: 1,
    terminal: 'terminal-1',
    client: { type: 'desktop', id: 'desktop-1' },
    capabilities: { coveredOutput: 1 }
  } as const
  const stream = await initializeMultiplexStream(connection, request, PTY_ID, () => {})
  if (!stream) {
    throw new Error('stream did not attach')
  }
  const hostRepliesSettled = async (): Promise<string[]> => {
    await runtime.parts.screens.serializeMainTerminalBuffer(PTY_ID)
    return hostReplies
  }
  return {
    runtime,
    stream,
    live,
    hostRepliesSettled,
    publishSnapshot: () => publishMultiplexInitialSnapshot(connection, request, stream),
    /** What a viewer seeded from the snapshot replies to the output that follows it. */
    viewerReplies: async (): Promise<string[]> => {
      const replies: string[] = []
      const viewer = new HeadlessEmulator({
        cols: 80,
        rows: 24,
        onQueryReply: (reply) => replies.push(reply)
      })
      await viewer.write(snapshot)
      await viewer.write(live.join(''), { forwardQueryReplies: true })
      viewer.dispose()
      return replies
    }
  }
}

// Neither the image nor the output that is sent after it holds these.
it.each([
  ['shows all of it', ['text\x07\x1b]52;c;aGk', '=\x07\x1b]0;done\x07', 'end$ '], 5, ''],
  ['shows its start', ['text\x07\x1b]52;c;aGk=\x07\x1b]0;done\x07end$ '], 5, ''],
  ['ends inside its title', ['text\x07\x1b]52;c;aGk=\x07\x1b]0;done\x07end$ '], 8, '\x1b]0;do']
])(
  'sends bells, clipboard writes and titles in late output once when the first image %s',
  async (_what, blocks, notShown, escapeTail) => {
    const { runtime, stream, live, publishSnapshot } = await attachToHiddenPty()
    vi.spyOn(runtime.parts.screens, 'serializeTerminalBuffer').mockResolvedValue({
      data: 'text',
      pendingEscapeTailAnsi: escapeTail,
      cols: 80,
      rows: 24,
      seq: blocks.join('').length - notShown,
      source: 'headless'
    })
    await publishSnapshot()
    for (const block of blocks) {
      runtime.parts.ingestion.onPtyData(PTY_ID, block, NOW)
      stream.outputBatcher.flush()
    }

    const sent = live.join('')
    const { chunkContainsBell } = createBellDetector()
    expect([...sent].filter((char) => chunkContainsBell(char))).toHaveLength(1)
    expect(sent.split('\x1b]52;c;aGk=\x07')).toHaveLength(2)
    expect(sent.split('\x1b]0;done\x07')).toHaveLength(2)
    expect(sent.endsWith('end$ ')).toBe(true)
    expect(sent).not.toContain('text')
  }
)

it.each([
  ['before', false],
  ['only after', true]
])(
  'has the viewer answer every query its initial snapshot covers once, in output order, when they reach the server %s it',
  async (_when, late) => {
    const view = await attachToHiddenPty()
    // Late output would answer in any form that a terminal accepts, so handing it back must too.
    const output = `$ \x1b[6n\x1b[?2004$p\x1b[?u\x1b[c${late ? '\x1b[06n\x9b6n\x9bc' : ''}`
    if (late) {
      vi.spyOn(view.runtime.parts.screens, 'serializeTerminalBuffer').mockResolvedValue({
        data: '$ ',
        cols: 80,
        rows: 24,
        seq: output.length,
        source: 'headless'
      })
      await view.publishSnapshot()
    }
    view.runtime.parts.ingestion.onPtyData(PTY_ID, output, NOW)
    if (!late) {
      await view.publishSnapshot()
    }

    expect(await view.viewerReplies()).toEqual([
      '\x1b[1;3R',
      '\x1b[?2004;2$y',
      '\x1b[?0u',
      '\x1b[?1;2c',
      ...(late ? ['\x1b[1;3R', '\x1b[1;3R', '\x1b[?1;2c'] : [])
    ])
    expect(await view.hostRepliesSettled()).toEqual([])
  }
)

it('has the viewer answer a whole burst of queries that its initial snapshot covers', async () => {
  const view = await attachToHiddenPty()
  const output = '\x1b[c'.repeat(100)
  vi.spyOn(view.runtime.parts.screens, 'serializeTerminalBuffer').mockResolvedValue({
    data: '$ ',
    cols: 80,
    rows: 24,
    seq: output.length,
    source: 'headless'
  })
  await view.publishSnapshot()
  view.runtime.parts.ingestion.onPtyData(PTY_ID, output, NOW)
  expect(await view.viewerReplies()).toHaveLength(100)
})

it('hands back only the stateless queries when the view leaves before its snapshot', async () => {
  const view = await attachToHiddenPty()
  view.runtime.parts.ingestion.onPtyData(PTY_ID, '$ \x1b[6n\x1b[c', NOW)
  answerUndeliveredYieldedQueries(view.runtime, view.stream)

  // A cursor reply this late can land after the program stopped waiting for it.
  expect(await view.hostRepliesSettled()).toEqual(['\x1b[?1;2c'])
})

const ASK = '\x1b[c'
const ANSWER = '\x1b[?1;2c'

/** A view that waits for an image with a query behind it, next to a hidden view. */
async function queryBehindImage(before = '') {
  const connection = connectionWithSixBytesOfCredit()
  const { state, runtime, open, receive } = connection
  state.ackTotalWindowBytes = 8 * 1024 * 1024
  const hostReplies: string[] = []
  runtime.parts.ptyHost.setPtyController({
    write: (_ptyId, data) => {
      hostReplies.push(data)
      return true
    },
    kill: () => true,
    getForegroundProcess: async () => null,
    getSize: () => ({ cols: 80, rows: 24 })
  })
  markHiddenRendererPty(PTY_ID)
  const stream = await open(1, PTY_ID)
  const hidden = await open(2, PTY_ID)
  receive(hidden, TerminalStreamOpcode.SetOutputPaused, { paused: true })
  const image = Promise.withResolvers<void>()
  const output = `${before}$ ${ASK}`
  vi.spyOn(runtime.parts.screens, 'serializeAuthoritativeTerminalBuffer').mockImplementation(
    async () => {
      await image.promise
      return { data: 'IMAGE', cols: 80, rows: 24, seq: output.length, source: 'headless' }
    }
  )
  const requested = state.sendRequestedSnapshot(stream, before ? {} : { requestId: 1 })
  for (const block of before ? [before, output.slice(before.length)] : [output]) {
    runtime.parts.ingestion.onPtyData(PTY_ID, block, NOW)
  }
  return {
    pause: (paused: boolean) => receive(stream, TerminalStreamOpcode.SetOutputPaused, { paused }),
    leave: () => state.detachStream(stream.streamId, null),
    finishImage: async () => {
      image.resolve()
      await requested
      stream.outputBatcher.flush()
      await vi.waitFor(() => expect(stream.ackRecoverySnapshotInFlight).toBe(false))
    },
    hostReplies: async () => {
      await runtime.parts.screens.serializeMainTerminalBuffer(PTY_ID)
      return hostReplies
    },
    sentToView: () => connection.events.filter((event) => JSON.stringify(event).includes('[c'))
  }
}

type QueryBehindImage = Awaited<ReturnType<typeof queryBehindImage>>

it.each<[string, string, string, (view: QueryBehindImage) => unknown]>([
  ['view', 'the pause ends before the image is there', '', (view) => view.pause(false)],
  ['host', 'the image is there during the pause', '', () => {}],
  [
    'host',
    'a second pause begins before the image is there',
    '',
    (view) => {
      view.pause(false)
      view.pause(true)
    }
  ],
  ['host', 'the view leaves', '', (view) => view.leave()],
  [
    'view',
    'too much output waits, so that it is dropped for a second image',
    'x'.repeat(256 * 1024),
    (view) => view.pause(false)
  ],
  ['host', 'the same happens during the pause', 'x'.repeat(256 * 1024), () => {}]
])(
  'has only the %s answer a query that waits for an image in a pause when %s',
  async (owner, _when, before, change) => {
    const view = await queryBehindImage(before)
    view.pause(true)
    expect(await view.hostReplies()).toEqual([])
    await change(view)
    await view.finishImage()
    view.pause(false)

    expect(await view.hostReplies()).toEqual(owner === 'host' ? [ANSWER] : [])
    expect(view.sentToView()).toHaveLength(owner === 'view' ? 1 : 0)
  }
)
