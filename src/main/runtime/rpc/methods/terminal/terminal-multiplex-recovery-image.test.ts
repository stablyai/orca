import { expect, it, vi } from 'vitest'
import {
  TerminalStreamOpcode,
  decodeTerminalStreamText
} from '#shared/terminal/stream/terminal-stream-protocol'
import { connectionWithSixBytesOfCredit } from './terminal-multiplex-connection-fixture'
import { continueBehindImage } from './terminal-multiplex-recovery-image'

const NOW = 1_000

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

const CLIPBOARD = '\x1b]52;c;aGk=\x1b\\'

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
  const { sendFrame } = state
  const tails: unknown[] = []
  state.sendFrame = (id, opcode, payload, ...rest) => {
    if (opcode === TerminalStreamOpcode.SnapshotStart) {
      tails.push(JSON.parse(decodeTerminalStreamText(payload!)).pendingEscapeTailAnsi)
    }
    return sendFrame(id, opcode, payload, ...rest)
  }
  await state.sendRequestedSnapshot(stream, { requestId: 1 })
  expect(tails).toEqual([start])

  stream.ackPendingOutputOverflowed = true
  await state.sendAckRecoverySnapshot(stream)
  events.length = 0
  ingestion.onPtyData(stream.ptyId, '\\two', NOW)
  stream.outputBatcher.flush()
  expect(events).toEqual([
    [1, `\x18\x1b^\x1b\\${CLIPBOARD}\x1b`],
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
    [1, `\x18\x1b^\x1b\\${CLIPBOARD}\x1b`],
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
    [1, `\x18\x1b^\x1b\\${CLIPBOARD}\x1b`],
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
