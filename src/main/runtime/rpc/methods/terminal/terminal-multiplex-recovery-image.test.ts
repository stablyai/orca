import { afterEach, describe, expect, it, vi } from 'vitest'
import { LEAVE_SEQUENCE } from '#shared/terminal/output/terminal-covered-output-signals'
import {
  TerminalStreamOpcode,
  decodeTerminalStreamText
} from '#shared/terminal/stream/terminal-stream-protocol'
import {
  _resetHiddenRendererPtyDeliveryGateForTest,
  markHiddenRendererPty
} from '../../../../pty/delivery/pty-hidden-delivery-gate'
import { connectionWithSixBytesOfCredit } from './terminal-multiplex-connection-fixture'
import { publishMultiplexInitialSnapshot } from './terminal-multiplex-initial-snapshot'
import { continueBehindImage } from './terminal-multiplex-recovery-image'

const NOW = 1_000

afterEach(_resetHiddenRendererPtyDeliveryGateForTest)

it.each([
  ['a repaint', {}, 1],
  ['a tagged image', { requestId: 1 }, 2]
])(
  'sends no image older than %s that the viewer asked for meanwhile',
  async (_what, request, images) => {
    const { state, events, runtime, open } = connectionWithSixBytesOfCredit()
    state.ackTotalWindowBytes = 8 * 1024 * 1024
    const stream = await open(1)
    const captured = Promise.withResolvers<void>()
    const image = (data: string, seq: number) =>
      ({ data, cols: 80, rows: 24, seq, source: 'headless' }) as const
    runtime.parts.ingestion.onPtyData(stream.ptyId, 'old new', NOW)
    vi.spyOn(runtime.parts.screens, 'serializeAuthoritativeTerminalBuffer')
      .mockImplementationOnce(async () => {
        await captured.promise
        return image('old', 3)
      })
      .mockResolvedValue(image('old new', 7))
    stream.ackPendingOutputOverflowed = true
    const recovery = state.sendAckRecoverySnapshot(stream)
    await state.sendRequestedSnapshot(stream, request)
    captured.resolve()
    await recovery

    // The app skips output up to its last image, so 'new' would be gone.
    expect(events.filter((event) => Array.isArray(event) && event[1].startsWith('old'))).toEqual(
      Array.from({ length: images }, () => [1, 'old new'])
    )
  }
)

// The image was taken at 500, but the server lost the connection after 300; the lost 200 never arrive.
it.each([
  ['reattaches to it', { value: 520, generation: 'continued', connection: 2 }],
  ['starts another', { value: 0, generation: 'reset', connection: 2 }]
] as const)('draws new output after the server loses its daemon and %s', async (_how, attached) => {
  const { state, events, runtime, open, receive } = connectionWithSixBytesOfCredit()
  state.ackTotalWindowBytes = 8 * 1024 * 1024
  const stream = await open(1)
  const { ingestion, output, screens } = runtime.parts
  screens.synchronizePtyOutputSequenceFromProvider(stream.ptyId, {
    value: 0,
    generation: 'reset',
    connection: 1
  })
  ingestion.onPtyData(stream.ptyId, 'x'.repeat(300), NOW)
  stream.outputBatcher.flush()
  receive(stream, TerminalStreamOpcode.Ack, { bytes: 300 })
  vi.spyOn(screens, 'serializeAuthoritativeTerminalBuffer').mockResolvedValueOnce({
    data: 'x'.repeat(500),
    cols: 80,
    rows: 24,
    seq: 500,
    source: 'headless'
  })
  stream.ackPendingOutputOverflowed = true
  await state.sendAckRecoverySnapshot(stream)
  output.outputSequences.noteEndpointLoss(stream.ptyId, 1)
  screens.synchronizePtyOutputSequenceFromProvider(stream.ptyId, attached, 300)
  const seqs: unknown[] = []
  const { sendFrame } = state
  state.sendFrame = (id, opcode, payload, ...rest) => {
    if (opcode === TerminalStreamOpcode.SnapshotStart) {
      seqs.push(JSON.parse(decodeTerminalStreamText(payload!)).seq)
    }
    return sendFrame(id, opcode, payload, ...rest)
  }
  events.length = 0
  ingestion.onPtyData(stream.ptyId, 'NEW OUTPUT', NOW)
  stream.outputBatcher.flush()

  await vi.waitFor(() => expect(JSON.stringify(events)).toContain('NEW OUTPUT'))
  // The app ignores output up to its last image's position, so it needs an image in the new numbering.
  expect(seqs).toEqual([310])
})

// The app asks for an image; the output that arrives meanwhile waits until the answer is out.
it('keeps a title whole when an image is pushed while the app waits for another', async () => {
  const { state, events, runtime, open } = connectionWithSixBytesOfCredit()
  state.ackTotalWindowBytes = 8 * 1024 * 1024
  const stream = await open(1)
  const { ingestion, screens } = runtime.parts
  const [before, after] = ['one\x1b]0;ti', 'tle\x07two']
  ingestion.onPtyData(stream.ptyId, before, NOW)
  const answer = Promise.withResolvers<void>()
  const image = (data: string, seq: number) =>
    ({ data, cols: 80, rows: 24, seq, source: 'headless' }) as const
  vi.spyOn(screens, 'serializeAuthoritativeTerminalBuffer')
    .mockImplementationOnce(async () => {
      await answer.promise
      return image('one', before.length)
    })
    .mockResolvedValueOnce(image('onetwo', before.length + after.length))
  const requested = state.sendRequestedSnapshot(stream, { requestId: 1 })
  ingestion.onPtyData(stream.ptyId, after, NOW)
  stream.ackPendingOutputOverflowed = true
  events.length = 0
  await state.sendAckRecoverySnapshot(stream)
  answer.resolve()
  await requested

  expect(events).toContainEqual([1, '\x18\x1b^\x1b\\\x1b]0;title\x07'])
})

it('sends the output that only the first image showed when the app then gets an older one', async () => {
  const { state, events, runtime, open } = connectionWithSixBytesOfCredit()
  state.ackTotalWindowBytes = 8 * 1024 * 1024
  const stream = await open(1)
  const { ingestion, output, screens } = runtime.parts
  ingestion.onPtyData(stream.ptyId, 'one', NOW)
  stream.outputBatcher.flush()
  const numbering = output.outputSequences.numberingOf(stream.ptyId)
  continueBehindImage(state, stream, { seq: 7, numbering, isFirst: true })
  vi.spyOn(screens, 'serializeAuthoritativeTerminalBuffer').mockResolvedValueOnce({
    data: 'one',
    cols: 80,
    rows: 24,
    seq: 3,
    source: 'headless'
  })
  await state.sendRequestedSnapshot(stream, { requestId: 1 })
  events.length = 0
  ingestion.onPtyData(stream.ptyId, ' two', NOW)
  stream.outputBatcher.flush()

  expect(events).toEqual([[1, ' two']])
})

it('leaves no hole when a recovery image is behind the first image', async () => {
  const { state, events, runtime, open } = connectionWithSixBytesOfCredit()
  state.ackTotalWindowBytes = 8 * 1024 * 1024
  const stream = await open(1)
  const { ingestion, output, screens } = runtime.parts
  ingestion.onPtyData(stream.ptyId, 'one', NOW)
  stream.outputBatcher.flush()
  const numbering = output.outputSequences.numberingOf(stream.ptyId)
  continueBehindImage(state, stream, { seq: 7, numbering, isFirst: true })
  const image = Promise.withResolvers<{
    data: string
    cols: number
    rows: number
    seq: number
    source: 'headless'
  }>()
  vi.spyOn(screens, 'serializeAuthoritativeTerminalBuffer').mockReturnValueOnce(image.promise)
  stream.ackPendingOutputOverflowed = true
  const recovery = state.sendAckRecoverySnapshot(stream)
  ingestion.onPtyData(stream.ptyId, ' two six', NOW)
  events.length = 0
  image.resolve({ data: 'one', cols: 80, rows: 24, seq: 3, source: 'headless' })
  await recovery

  expect(events).toEqual([[1, ' six']])
})

it('answers with no image older than the one it pushed before', async () => {
  const { state, events, runtime, open } = connectionWithSixBytesOfCredit()
  const stream = await open(1)
  const image = { cols: 80, rows: 24, source: 'headless' } as const
  vi.spyOn(runtime.parts.screens, 'serializeAuthoritativeTerminalBuffer')
    .mockResolvedValueOnce({ ...image, data: 'old', seq: 3 })
    .mockResolvedValueOnce({ ...image, data: 'old new', seq: 7 })
  const numbering = runtime.parts.output.outputSequences.numberingOf(stream.ptyId)
  continueBehindImage(state, stream, { seq: 7, numbering })
  await state.sendRequestedSnapshot(stream, { requestId: 1 })

  expect(events.at(-1)).toEqual([1, 'old new'])
})

it.each([
  ['began before it was taken', 0, true],
  ['began when every try was too old', 4, true],
  ['hid that it misses dropped output', 1, false]
])(
  'sends the image that the viewer asked for after a pause that %s',
  async (_how, tries, isSent) => {
    const { state, events, runtime, open, receive } = connectionWithSixBytesOfCredit()
    state.ackTotalWindowBytes = 8 * 1024 * 1024
    const stream = await open(1)
    if (isSent) {
      runtime.parts.ingestion.onPtyData(stream.ptyId, 'old new', NOW)
      stream.outputBatcher.flush()
    } else {
      stream.droppedThroughSeq = 7
    }
    const image = { data: 'old', cols: 80, rows: 24, seq: 3, source: 'headless' } as const
    const pause = (paused: boolean): void =>
      receive(stream, TerminalStreamOpcode.SetOutputPaused, { paused })
    const serialize = vi
      .spyOn(runtime.parts.screens, 'serializeAuthoritativeTerminalBuffer')
      .mockImplementation(async () => {
        if (serialize.mock.calls.length === tries) {
          pause(true)
        }
        return image
      })
    if (tries === 0) {
      pause(true)
    }
    await state.sendRequestedSnapshot(stream, {})
    await vi.waitFor(() => expect(stream.ackRecoverySnapshotInFlight).toBe(false))
    expect(stream.outputPaused).toBe(true)
    events.length = 0
    serialize.mockResolvedValue({ ...image, data: 'old new', seq: 7 })
    receive(stream, TerminalStreamOpcode.Ack, { bytes: stream.ackInFlightBytes })
    pause(false)
    await vi.waitFor(() => expect(events.at(-1)).toEqual([1, 'old new']))

    // Later pauses owe nothing.
    receive(stream, TerminalStreamOpcode.Ack, { bytes: 7 })
    await vi.waitFor(() => expect(stream.ackRecoverySnapshotInFlight).toBe(false))
    const taken = serialize.mock.calls.length
    pause(true)
    pause(false)
    expect(serialize).toHaveBeenCalledTimes(taken)
  }
)

it.each([
  ['marks an image without a request number as no answer', true, {}, 'ack-pending-overflow'],
  ['marks no answer', true, { requestId: 1 }, undefined],
  ['sends an older app the frames it knows', false, {}, undefined]
])('%s', async (_what, readsCoveredOutput, request, reason) => {
  const { state, events, runtime, open } = connectionWithSixBytesOfCredit()
  const stream = await open(1)
  Object.assign(stream, { readsCoveredOutput })
  vi.spyOn(runtime.parts.screens, 'serializeAuthoritativeTerminalBuffer').mockResolvedValue({
    data: 'IMAGE',
    cols: 80,
    rows: 24,
    seq: 0,
    source: 'headless'
  })
  await state.sendRequestedSnapshot(stream, request)
  const start = events.flat().find((text) => String(text).startsWith('{'))
  expect(JSON.parse(String(start)).reason).toBe(reason)
})

const CLIPBOARD = '\x1b]52;c;aGk=\x1b\\'

it('sends the signals that an image left waiting in a pause, and what comes behind them', async () => {
  const { state, events, runtime, open, receive } = connectionWithSixBytesOfCredit()
  state.ackTotalWindowBytes = 8 * 1024 * 1024
  const stream = await open(1)
  const seq = CLIPBOARD.length
  vi.spyOn(runtime.parts.screens, 'serializeAuthoritativeTerminalBuffer').mockImplementation(
    async () => {
      runtime.parts.ingestion.onPtyData(stream.ptyId, CLIPBOARD, NOW)
      receive(stream, TerminalStreamOpcode.SetOutputPaused, { paused: true })
      return { data: 'IMAGE', cols: 80, rows: 24, seq, source: 'headless' }
    }
  )
  await state.sendRequestedSnapshot(stream, {})
  receive(stream, TerminalStreamOpcode.SetOutputPaused, { paused: false })
  runtime.parts.ingestion.onPtyData(stream.ptyId, 'end', NOW)
  stream.outputBatcher.flush()

  expect(events.slice(-2)).toEqual([
    [1, expect.stringContaining(CLIPBOARD)],
    [1, 'end']
  ])
})

it('pushes no image that misses output which a pause dropped', async () => {
  const { state, events, runtime, open, receive } = connectionWithSixBytesOfCredit()
  state.ackTotalWindowBytes = 8 * 1024 * 1024
  const stream = await open(1)
  runtime.parts.ingestion.onPtyData(stream.ptyId, 'old new', NOW)
  stream.outputBatcher.flush()
  events.length = 0
  let tries = 0
  vi.spyOn(runtime.parts.screens, 'serializeAuthoritativeTerminalBuffer').mockImplementation(
    async () => {
      tries += 1
      if (tries === 3) {
        receive(stream, TerminalStreamOpcode.SetOutputPaused, { paused: true })
        receive(stream, TerminalStreamOpcode.SetOutputPaused, { paused: false })
      }
      const isOld = tries <= 3
      return {
        data: isOld ? 'old' : 'old new',
        cols: 80,
        rows: 24,
        seq: isOld ? 3 : 7,
        source: 'headless'
      }
    }
  )
  stream.ackPendingOutputOverflowed = true
  await state.sendAckRecoverySnapshot(stream)
  await vi.waitFor(() => expect(events.at(-1)).toEqual([1, 'old new']))

  expect(events.filter((event) => Array.isArray(event) && event[1] === 'old')).toEqual([])
})

// The image tells only the ESC, and showing it makes the viewer's terminal forget the start of the sequence.
it('sends a clipboard write again when an image cuts its end in half', async () => {
  const { state, events, runtime, open, receive } = connectionWithSixBytesOfCredit()
  state.ackTotalWindowBytes = 8 * 1024 * 1024
  const stream = await open(1)
  stream.ackWindowBytes = 1024
  const { ingestion, screens } = runtime.parts
  const start = CLIPBOARD.slice(0, -1)
  ingestion.onPtyData(stream.ptyId, start, NOW)
  stream.outputBatcher.flush()
  receive(stream, TerminalStreamOpcode.Ack, { bytes: start.length })
  const image = { data: 'one', cols: 80, rows: 24, pendingEscapeTailAnsi: '\x1b' } as const
  vi.spyOn(screens, 'serializeAuthoritativeTerminalBuffer').mockResolvedValue({
    ...image,
    seq: start.length,
    source: 'headless'
  })
  await state.sendRequestedSnapshot(stream, { requestId: 1 })
  stream.ackPendingOutputOverflowed = true
  await state.sendAckRecoverySnapshot(stream)
  events.length = 0
  ingestion.onPtyData(stream.ptyId, '\\two', NOW)
  stream.outputBatcher.flush()
  expect(events).toEqual([
    [1, `\x18\x1b^\x1b\\${start}`],
    [1, '\\two']
  ])
})

it('keeps a clipboard write whose end is cut by one image and covered by the next', async () => {
  const { state, events, runtime, open } = connectionWithSixBytesOfCredit()
  state.ackTotalWindowBytes = 8 * 1024 * 1024
  const stream = await open(1)
  const { ingestion, output, screens } = runtime.parts
  const start = CLIPBOARD.slice(0, -1)
  continueBehindImage(state, stream, {
    seq: start.length,
    pendingEscapeTailAnsi: '\x1b',
    numbering: output.outputSequences.numberingOf(stream.ptyId),
    isFirst: true
  })
  ingestion.onPtyData(stream.ptyId, start.slice(0, 9), NOW)
  stream.outputBatcher.flush()
  stream.ackWindowBytes = 1
  ingestion.onPtyData(stream.ptyId, `${start.slice(9)}\\two`, NOW)
  stream.outputBatcher.flush()
  vi.spyOn(screens, 'serializeAuthoritativeTerminalBuffer').mockResolvedValueOnce({
    data: 'two',
    cols: 80,
    rows: 24,
    seq: CLIPBOARD.length + 3,
    source: 'headless'
  })
  stream.ackWindowBytes = 1024
  events.length = 0
  stream.ackPendingOutputOverflowed = true
  await state.sendAckRecoverySnapshot(stream)
  expect(events).toContainEqual([1, `\x18\x1b^\x1b\\${CLIPBOARD}`])
})

it('sends a clipboard write that was still queued when two images cut its end in half', async () => {
  const { state, events, runtime, open, receive } = connectionWithSixBytesOfCredit()
  state.ackTotalWindowBytes = 8 * 1024 * 1024
  const stream = await open(1)
  const { ingestion, screens } = runtime.parts
  const start = CLIPBOARD.slice(0, -1)
  ingestion.onPtyData(stream.ptyId, 'one', NOW)
  stream.outputBatcher.flush()
  stream.ackWindowBytes = 1
  ingestion.onPtyData(stream.ptyId, start, NOW)
  stream.outputBatcher.flush()
  expect(stream.ackPendingOutput).toHaveLength(1)
  stream.ackWindowBytes = 1024
  vi.spyOn(screens, 'serializeAuthoritativeTerminalBuffer').mockResolvedValue({
    data: 'one',
    cols: 80,
    rows: 24,
    seq: start.length + 3,
    pendingEscapeTailAnsi: '\x1b',
    source: 'headless'
  })
  for (let images = 0; images < 2; images++) {
    stream.ackPendingOutputOverflowed = true
    await state.sendAckRecoverySnapshot(stream)
    receive(stream, TerminalStreamOpcode.Ack, { bytes: stream.ackInFlightBytes })
  }
  events.length = 0
  ingestion.onPtyData(stream.ptyId, '\\two', NOW)
  stream.outputBatcher.flush()
  expect(events).toEqual([
    [1, `\x18\x1b^\x1b\\${start}`],
    [1, '\\two']
  ])
})

it('keeps a clipboard write when the next image covers the end that was queued behind it', async () => {
  const { state, events, runtime, open } = connectionWithSixBytesOfCredit()
  state.ackTotalWindowBytes = 8 * 1024 * 1024
  const stream = await open(1)
  const { ingestion, screens } = runtime.parts
  const start = CLIPBOARD.slice(0, -1)
  ingestion.onPtyData(stream.ptyId, 'one', NOW)
  stream.outputBatcher.flush()
  stream.ackWindowBytes = 1
  for (const data of [start, '\\two']) {
    ingestion.onPtyData(stream.ptyId, data, NOW)
    stream.outputBatcher.flush()
  }
  const image = { cols: 80, rows: 24, source: 'headless' } as const
  vi.spyOn(screens, 'serializeAuthoritativeTerminalBuffer')
    .mockResolvedValueOnce({
      ...image,
      data: 'one',
      seq: start.length + 3,
      pendingEscapeTailAnsi: '\x1b'
    })
    .mockResolvedValueOnce({ ...image, data: 'onetwo', seq: CLIPBOARD.length + 6 })
  stream.ackPendingOutputOverflowed = true
  await state.sendAckRecoverySnapshot(stream)
  stream.ackWindowBytes = 1024
  stream.ackRecoveryAwaitedBytes = 0
  events.length = 0
  stream.ackPendingOutputOverflowed = true
  await state.sendAckRecoverySnapshot(stream)
  expect(events).toContainEqual([1, `\x18\x1b^\x1b\\${CLIPBOARD}`])
})

it('sends a clipboard write again when output passes the image that cuts its end in half', async () => {
  const { state, events, runtime, open } = connectionWithSixBytesOfCredit()
  state.ackTotalWindowBytes = 8 * 1024 * 1024
  const stream = await open(1)
  stream.ackWindowBytes = 1024
  const { ingestion, screens } = runtime.parts
  const start = CLIPBOARD.slice(0, -1)
  ingestion.onPtyData(stream.ptyId, start, NOW)
  stream.outputBatcher.flush()
  vi.spyOn(screens, 'serializeAuthoritativeTerminalBuffer').mockImplementationOnce(async () => {
    ingestion.onPtyData(stream.ptyId, '\\two', NOW)
    return {
      data: 'one',
      cols: 80,
      rows: 24,
      seq: start.length,
      pendingEscapeTailAnsi: '\x1b',
      source: 'headless'
    }
  })
  events.length = 0
  stream.ackPendingOutputOverflowed = true
  await state.sendAckRecoverySnapshot(stream)
  expect(events.slice(-2)).toEqual([
    [1, `\x18\x1b^\x1b\\${start}`],
    [1, '\\two']
  ])
})

it('keeps a clipboard write when a second image comes in the middle of its end', async () => {
  const { state, events, runtime, open } = connectionWithSixBytesOfCredit()
  state.ackTotalWindowBytes = 8 * 1024 * 1024
  const stream = await open(1)
  stream.ackWindowBytes = 1024
  const { ingestion, output, screens } = runtime.parts
  const [start, seq] = [CLIPBOARD.slice(0, -1), CLIPBOARD.length + 3]
  const numbering = output.outputSequences.numberingOf(stream.ptyId)
  continueBehindImage(state, stream, { seq, numbering, isFirst: true })
  ingestion.onPtyData(stream.ptyId, start.slice(0, 9), NOW)
  stream.outputBatcher.flush()
  ingestion.onPtyData(stream.ptyId, start.slice(9), NOW)
  stream.outputBatcher.flush()
  vi.spyOn(screens, 'serializeAuthoritativeTerminalBuffer').mockResolvedValueOnce({
    data: 'two',
    cols: 80,
    rows: 24,
    seq,
    source: 'headless'
  })
  stream.ackPendingOutputOverflowed = true
  await state.sendAckRecoverySnapshot(stream)
  ingestion.onPtyData(stream.ptyId, '\\two', NOW)
  stream.outputBatcher.flush()
  expect(events).toContainEqual([1, `\x18\x1b^\x1b\\${CLIPBOARD}`])
})

// The app asks for an image, and the output that arrives meanwhile waits until the answer is out.
it.each([
  ['sent', 1024],
  ['queued', 1],
  ['covered by the image before', 1024]
])(
  'keeps a clipboard write whose start was %s when its end waits behind a newer image',
  async (where, ackWindowBytes) => {
    const { state, events, runtime, open } = connectionWithSixBytesOfCredit()
    state.ackTotalWindowBytes = 8 * 1024 * 1024
    const stream = await open(1)
    const { ingestion, output, screens } = runtime.parts
    ingestion.onPtyData(stream.ptyId, 'one', NOW)
    stream.outputBatcher.flush()
    if (where.startsWith('covered')) {
      const numbering = output.outputSequences.numberingOf(stream.ptyId)
      continueBehindImage(state, stream, { seq: 2 + CLIPBOARD.length, numbering })
    }
    stream.ackWindowBytes = ackWindowBytes
    ingestion.onPtyData(stream.ptyId, CLIPBOARD.slice(0, -1), NOW)
    stream.outputBatcher.flush()
    stream.ackWindowBytes = 1024
    const answer = Promise.withResolvers<void>()
    const image = { data: 'one', cols: 80, rows: 24, source: 'headless' } as const
    vi.spyOn(screens, 'serializeAuthoritativeTerminalBuffer')
      .mockImplementationOnce(async () => {
        await answer.promise
        return { ...image, seq: 2 + CLIPBOARD.length, pendingEscapeTailAnsi: '\x1b' }
      })
      .mockResolvedValueOnce({ ...image, seq: 6 + CLIPBOARD.length })
    const requested = state.sendRequestedSnapshot(stream, { requestId: 1 })
    ingestion.onPtyData(stream.ptyId, '\\two', NOW)
    stream.ackPendingOutputOverflowed = true
    events.length = 0
    await state.sendAckRecoverySnapshot(stream)
    answer.resolve()
    await requested
    stream.outputBatcher.flush()

    expect(events).toContainEqual([1, `\x18\x1b^\x1b\\${CLIPBOARD}`])
  }
)

const FULL_WINDOW = 'abcdef'
const SIGNALS = `\x07${CLIPBOARD}`

/** The image shows `shown`, which is still queued when it comes. */
async function replaceQueuedOutput(kind: string, shown: string, blocks: readonly string[]) {
  const connection = connectionWithSixBytesOfCredit()
  const { state, events, runtime, open, receive } = connection
  const stream = await open(1)
  const { ingestion, records, queries, screens } = runtime.parts
  vi.spyOn(records, 'resolveLiveLeafForHandle').mockReturnValue({ ptyId: stream.ptyId })
  vi.spyOn(queries, 'readTerminal').mockResolvedValue({
    handle: stream.terminal,
    status: 'running',
    tail: [],
    truncated: false,
    nextCursor: null
  })
  if (kind !== 'first') {
    ingestion.onPtyData(stream.ptyId, FULL_WINDOW, NOW)
    stream.outputBatcher.flush()
  }
  markHiddenRendererPty(stream.ptyId)
  stream.buffering = kind === 'first'
  const image = {
    data: 'IMAGE',
    cols: 80,
    rows: 24,
    seq: (kind === 'first' ? 0 : FULL_WINDOW.length) + shown.length,
    source: 'headless'
  } as const
  const captured = Promise.withResolvers<void>()
  for (const method of [
    'serializeTerminalBuffer',
    'serializeAuthoritativeTerminalBuffer'
  ] as const) {
    vi.spyOn(screens, method).mockImplementation(async () => {
      await captured.promise
      return image
    })
  }
  stream.ackPendingOutputOverflowed = kind === 'pushed'
  const published =
    kind === 'first'
      ? publishMultiplexInitialSnapshot(state, { streamId: 1, terminal: stream.terminal }, stream)
      : kind === 'pushed'
        ? state.sendAckRecoverySnapshot(stream)
        : state.sendRequestedSnapshot(stream, {})
  for (const block of blocks) {
    ingestion.onPtyData(stream.ptyId, block, NOW)
    if (kind !== 'first') {
      stream.outputBatcher.flush()
    }
  }
  events.length = 0
  captured.resolve()
  await published
  state.ackTotalWindowBytes = 8 * 1024 * 1024
  receive(stream, TerminalStreamOpcode.Ack, { bytes: stream.ackInFlightBytes })
  const sent = events.map((event) => (Array.isArray(event) ? event[1] : '')).join('')
  return sent.slice(sent.indexOf('IMAGE') + 5).replaceAll(LEAVE_SEQUENCE, '')
}

describe.each(['first', 'pushed', 'requested'])('behind a %s image', (kind) => {
  it('puts no later escape in front of the queued output it still sends', async () => {
    const [shown, rest] = ['shown\x1b[c', 'hello world\r\n\x1b]52;c;aG']
    expect(await replaceQueuedOutput(kind, shown, [shown, rest])).toBe(`\x1b[c${rest}`)
  })

  it('sends the signals and the split query of the output it replaces, each once', async () => {
    const shown = `text${SIGNALS}\x1b[`
    expect(await replaceQueuedOutput(kind, shown, [`text${SIGNALS}`, '\x1b[', 'cafter'])).toBe(
      `${SIGNALS}\x1b[cafter`
    )
  })
})

it('sends the signals of output that a full queue dropped', async () => {
  const { state, events, runtime, open } = connectionWithSixBytesOfCredit()
  const stream = await open(1)
  const { ingestion, output, screens } = runtime.parts
  vi.spyOn(screens, 'serializeAuthoritativeTerminalBuffer').mockImplementation(async () => ({
    data: 'IMAGE',
    cols: 80,
    rows: 24,
    seq: output.outputSequences.of(stream.ptyId),
    source: 'headless'
  }))
  for (const block of [
    FULL_WINDOW,
    SIGNALS,
    ...Array.from({ length: 6 }, () => 'y'.repeat(50_000))
  ]) {
    ingestion.onPtyData(stream.ptyId, block, NOW)
    stream.outputBatcher.flush()
  }
  expect(stream.ackPendingOutputOverflowed).toBe(true)
  state.ackTotalWindowBytes = 8 * 1024 * 1024
  await state.sendAckRecoverySnapshot(stream)

  expect(JSON.stringify(events).split(JSON.stringify(SIGNALS).slice(1, -1))).toHaveLength(2)
})

/** A recovery image that is still being taken when the viewer gets the newer one that it asked for. */
async function openWithNewerImageThanRecovery(queued: string) {
  const { state, events, runtime, open, receive } = connectionWithSixBytesOfCredit()
  state.ackTotalWindowBytes = 8 * 1024 * 1024
  const stream = await open(1)
  const { ingestion, output, screens } = runtime.parts
  const print = (text: string): void => {
    ingestion.onPtyData(stream.ptyId, text, NOW)
    stream.outputBatcher.flush()
  }
  const image = (data: string, seq: number) =>
    ({ data, cols: 80, rows: 24, seq, source: 'headless' }) as const
  const captured = Promise.withResolvers<void>()
  print(FULL_WINDOW)
  vi.spyOn(screens, 'serializeAuthoritativeTerminalBuffer')
    .mockImplementationOnce(async () => {
      await captured.promise
      return image('OLDER', FULL_WINDOW.length)
    })
    .mockResolvedValueOnce(image('NEWER', FULL_WINDOW.length + queued.length))
    .mockImplementation(async () => image('LATEST', output.outputSequences.of(stream.ptyId)))
  stream.ackPendingOutputOverflowed = true
  const recovery = state.sendAckRecoverySnapshot(stream)
  print(queued)
  const settle = async (): Promise<string> => {
    captured.resolve()
    await recovery
    for (let round = 0; round < 5; round += 1) {
      receive(stream, TerminalStreamOpcode.Ack, { bytes: stream.ackInFlightBytes })
      await vi.dynamicImportSettled()
    }
    return events.map((event) => (Array.isArray(event) ? event[1] : '')).join('')
  }
  return { state, stream, print, settle }
}

it('leaves no hole when output behind the image that the viewer asked for was dropped', async () => {
  const { state, stream, print, settle } = await openWithNewerImageThanRecovery('shown')
  for (let block = 0; block < 6; block += 1) {
    print('y'.repeat(50_000))
  }
  await state.sendRequestedSnapshot(stream, {})

  expect(await settle()).toContain('LATEST')
})

it('keeps the start of a clipboard write when a full queue drops what is in front of its end', async () => {
  const start = `\x1b]52;c;${'A'.repeat(100_000)}`
  const { state, stream, print, settle } = await openWithNewerImageThanRecovery(`\x07${start}`)
  print('AAAA\x07')
  await state.sendRequestedSnapshot(stream, {})
  for (let block = 0; block < 4; block += 1) {
    print('z'.repeat(45_000))
  }

  expect(await settle()).toContain(`${start}AAAA\x07`)
})

it('joins no output from both sides of a pause, and keeps what the older part needs', async () => {
  const { state, events, runtime, open, receive } = connectionWithSixBytesOfCredit()
  state.ackTotalWindowBytes = 8 * 1024 * 1024
  const stream = await open(1)
  const { ingestion, screens } = runtime.parts
  const captured = Promise.withResolvers<void>()
  markHiddenRendererPty(stream.ptyId)
  vi.spyOn(screens, 'serializeAuthoritativeTerminalBuffer').mockImplementation(async () => {
    await captured.promise
    return { data: 'IMAGE', cols: 80, rows: 24, seq: 0, source: 'headless' }
  })
  const answered = state.sendRequestedSnapshot(stream, { requestId: 1 })
  const print = (text: string): void => void ingestion.onPtyData(stream.ptyId, text, NOW)
  print('older')
  receive(stream, TerminalStreamOpcode.SetOutputPaused, { paused: true })
  print('\x1b]52;c;aGk=\x07lost')
  receive(stream, TerminalStreamOpcode.SetOutputPaused, { paused: false })
  print('newer')
  expect(stream.unreadOutput?.reader.settledSeq).toBe(0)
  captured.resolve()
  await answered

  expect(events.filter(Array.isArray).map(([, text]) => text)).toEqual([
    expect.stringContaining('scrollback'),
    'IMAGE',
    'older',
    'newer'
  ])
})

it.each([
  ['saw begin', true],
  ['reattached inside of', false]
])('leaves whole an escape that the server %s before the viewer came', async (_how, sawBegin) => {
  const { state, events, runtime, open } = connectionWithSixBytesOfCredit()
  state.ackTotalWindowBytes = 8 * 1024 * 1024
  const { ingestion, output, screens } = runtime.parts
  const print = (text: string): void => void ingestion.onPtyData('term-1', text, NOW)
  if (sawBegin) {
    print('hello \x1b]0;t')
  } else {
    const attached = { value: 11, generation: 'continued', connection: 1 } as const
    screens.synchronizePtyOutputSequenceFromProvider('term-1', attached)
  }
  const stream = await open(1)
  const numbering = output.outputSequences.numberingOf('term-1')
  // The image shows output that this log has, but not from its beginning.
  print('it')
  stream.outputBatcher.flush()
  events.length = 0
  continueBehindImage(state, stream, { seq: 13, pendingEscapeTailAnsi: '\x1b]0;tit', numbering })
  print('le')
  stream.outputBatcher.flush()
  expect(events).toEqual([[1, 'le']])

  print('\x07end')
  const signals = { seq: 19, numbering }
  stream.unreadOutput!.reader.settledSeq = 13
  continueBehindImage(state, stream, signals)
  state.flushAckPendingOutput(stream)
  expect(events[1]).toEqual([1, `${LEAVE_SEQUENCE}\x1b]0;title\x07`])
})
