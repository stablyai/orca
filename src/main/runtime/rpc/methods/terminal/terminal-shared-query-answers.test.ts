import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  TERMINAL_STREAM_INPUT_FLAG_QUERY_REPLY,
  TerminalStreamOpcode,
  encodeTerminalStreamJson,
  encodeTerminalStreamText
} from '#shared/terminal/stream/terminal-stream-protocol'
import {
  _resetHiddenRendererPtyDeliveryGateForTest,
  markHiddenRendererPty
} from '../../../../ipc/pty/delivery/pty-hidden-delivery-gate'
import { connectionWithSixBytesOfCredit } from './terminal-multiplex-connection-fixture'
import { continueBehindImage } from './terminal-multiplex-recovery-image'
import type { TerminalMultiplexStream } from './terminal-stream-types'

const ASK_CURSOR = '\x1b[6n'
const SHIFT_F3 = '\x1b[1;2R'

beforeEach(() => {
  vi.useFakeTimers({ now: 1_000_000 })
})
afterEach(() => {
  _resetHiddenRendererPtyDeliveryGateForTest()
  vi.useRealTimers()
})

async function twoViews() {
  const { state, events, runtime, open } = connectionWithSixBytesOfCredit()
  state.ackTotalWindowBytes = 8 * 1024 * 1024
  const written: string[] = []
  vi.spyOn(runtime.parts.input, 'sendTerminal').mockImplementation(async (handle, action) => {
    written.push(action.text ?? '')
    return { handle, accepted: true, bytesWritten: 0 }
  })
  markHiddenRendererPty('term')
  const first = await open(1, 'term')
  const second = await open(2, 'term')
  const send = async (stream: TerminalMultiplexStream, text: string, isReply: boolean) => {
    stream.inputSessionId = null
    state.handleSlotFrame(stream, {
      streamId: stream.streamId,
      opcode: TerminalStreamOpcode.Input,
      seq: 0,
      ...(isReply ? { flags: TERMINAL_STREAM_INPUT_FLAG_QUERY_REPLY } : {}),
      payload: encodeTerminalStreamText(text)
    })
    await vi.advanceTimersByTimeAsync(0)
  }
  return {
    state,
    events,
    runtime,
    written,
    first,
    second,
    print: (text: string) => runtime.parts.ingestion.onPtyData('term', text, Date.now()),
    reply: (stream: TerminalMultiplexStream, text: string) => send(stream, text, true),
    type: (stream: TerminalMultiplexStream, text: string) => send(stream, text, false)
  }
}

it.each([0, 200, 2000])(
  'gives each query one answer when the second view answers %i ms later',
  async (delay) => {
    const { first, second, print, reply, written } = await twoViews()
    print(`${ASK_CURSOR}${ASK_CURSOR}`)
    await reply(first, '\x1b[3;1R')
    await reply(first, '\x1b[3;2R')
    await vi.advanceTimersByTimeAsync(delay)
    await reply(second, '\x1b[3;1R')
    await reply(second, '\x1b[3;2R')

    expect(written).toEqual(['\x1b[3;1R', '\x1b[3;2R'])
  }
)

it('counts one answer to a query that a view got only the end of', async () => {
  const { state, first, second, print, reply, written } = await twoViews()
  const pause = (paused: boolean) =>
    state.handleSlotFrame(first, {
      streamId: first.streamId,
      opcode: TerminalStreamOpcode.SetOutputPaused,
      seq: 0,
      payload: encodeTerminalStreamJson({ paused })
    })
  pause(true)
  print('\x1b[1')
  pause(false)
  print('6t\x1b[c')
  await reply(first, '\x1b[6;20;10t')
  await reply(second, '\x1b[6;20;10t')

  expect(written).toEqual(['\x1b[6;20;10t'])
})

it('keeps typed keys that look like the answer', async () => {
  const { first, second, print, reply, type, written } = await twoViews()
  print(ASK_CURSOR)
  await reply(first, SHIFT_F3)
  await type(second, SHIFT_F3)
  await reply(second, SHIFT_F3)
  await type(first, SHIFT_F3)
  await type(second, SHIFT_F3)

  expect(written).toEqual([SHIFT_F3, SHIFT_F3, SHIFT_F3, SHIFT_F3])
})

it('never drops what a view sends that does not mark its replies', async () => {
  const { first, second, print, reply, type, written } = await twoViews()
  second.supportsQueryReplyInputFlag = false
  print(`${ASK_CURSOR}\x1b[c`)
  await type(second, SHIFT_F3)
  await reply(first, '\x1b[5;7R')
  await type(second, '\x1b[5;7R')
  await type(second, '\x1b[?1;2c')
  await reply(first, '\x1b[?1;2c')

  expect(written).toEqual([SHIFT_F3, '\x1b[5;7R', '\x1b[5;7R', '\x1b[?1;2c'])
})

it('keeps every byte of a message that holds more than the repeated answer', async () => {
  const { first, second, print, reply, written } = await twoViews()
  print('\x1b[c')
  await reply(first, '\x1b[?1;2c')
  await reply(second, '\x1b[?1;2cls')
  await reply(second, 'a\x1b[?1;2c')

  expect(written).toEqual(['\x1b[?1;2c', '\x1b[?1;2cls', 'a\x1b[?1;2c'])
})

it('takes the late answer when the faster view left without one', async () => {
  const { state, first, second, print, reply, written } = await twoViews()
  print('\x1b[c')
  state.detachStream(first.streamId, null)
  await reply(second, '\x1b[?1;2c')

  expect(written).toEqual(['\x1b[?1;2c'])
})

it.each<[string, (views: Awaited<ReturnType<typeof twoViews>>) => unknown]>([
  ['the other view left', ({ state, first }) => state.detachStream(first.streamId, null)],
  ['the query is too old', () => vi.advanceTimersByTimeAsync(10_001)],
  [
    'output positions changed',
    ({ runtime }) =>
      vi.spyOn(runtime.parts.output.outputSequences, 'numberingOf').mockReturnValue(99)
  ]
])('lets an answer through once %s', async (_when, change) => {
  const views = await twoViews()
  views.print(ASK_CURSOR)
  await views.reply(views.first, '\x1b[3;1R')
  await change(views)
  await views.reply(views.second, '\x1b[3;1R')

  expect(views.written).toEqual(['\x1b[3;1R', '\x1b[3;1R'])
})

it('counts one answer to a query that an image shows to one of the views', async () => {
  const { state, events, runtime, first, second, print, reply, written } = await twoViews()
  const numbering = runtime.parts.output.outputSequences.numberingOf('term')
  continueBehindImage(state, second, { seq: 7, numbering })
  print('\x1b[ctext')
  first.outputBatcher.flush()
  second.outputBatcher.flush()
  const asked = events.filter((event) => Array.isArray(event) && event[1].includes('\x1b[c'))
  await reply(second, '\x1b[?1;2c')
  await reply(first, '\x1b[?1;2c')

  expect(asked).toHaveLength(2)
  expect(written).toEqual(['\x1b[?1;2c'])
})

it('takes the other answer when the first one could not be written', async () => {
  const { runtime, first, second, print, reply, written } = await twoViews()
  print('\x1b[c')
  vi.mocked(runtime.parts.input.sendTerminal).mockRejectedValueOnce(
    new Error('terminal_not_writable')
  )
  await reply(first, '\x1b[?1;2c')
  await reply(second, '\x1b[?1;2c')

  expect(written).toEqual(['\x1b[?1;2c'])
})

it('lets the answers to several colors in one query through', async () => {
  const { first, second, print, reply, written } = await twoViews()
  const color = '\x1b]11;rgb:1010/1010/1010\x1b\\'
  print('\x1b]11;?\x07')
  await reply(first, color)
  print('\x1b]10;?;?\x07')
  await reply(second, color)

  expect(written).toEqual([color, color])
})

it('leaves a cursor query to the view that got it when an image shows it to the other', async () => {
  const { state, events, runtime, first, second, print } = await twoViews()
  const numbering = runtime.parts.output.outputSequences.numberingOf('term')
  continueBehindImage(state, second, { seq: 8, numbering })
  print(`${ASK_CURSOR}text`)
  first.outputBatcher.flush()
  second.outputBatcher.flush()

  const asked = events.filter((event) => Array.isArray(event) && event[1].includes(ASK_CURSOR))
  expect(asked).toEqual([[1, expect.any(String)]])
})

it.each(['\x1b[c', '\x1b[0;1c'])(
  'passes the answer to a query for one view alone: %j',
  async (query) => {
    const { first, second, print, reply, written } = await twoViews()
    print('\x1b[c')
    await reply(first, '\x1b[?1;2c')
    first.outputPaused = true
    print(query)
    await reply(second, '\x1b[?1;2c')
    await reply(second, '\x1b[?1;2c')

    expect(written).toEqual(['\x1b[?1;2c', '\x1b[?1;2c'])
  }
)
