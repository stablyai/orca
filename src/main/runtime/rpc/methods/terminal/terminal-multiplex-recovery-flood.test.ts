import { expect, it, vi } from 'vitest'
import { TerminalStreamOpcode } from '#shared/terminal/stream/terminal-stream-protocol'
import { connectionWithSixBytesOfCredit } from './terminal-multiplex-connection-fixture'

const SCREEN = 'the screen'
const SCREEN_WITH_HISTORY = `history, ${SCREEN}`
const nextTurn = () => new Promise((resolve) => setImmediate(resolve))

async function openFlooded(whileImageIsTaken = '') {
  const connection = connectionWithSixBytesOfCredit()
  const { state, runtime, events } = connection
  state.ackTotalWindowBytes = 8 * 1024 * 1024
  const stream = await connection.open(1)
  const { ingestion, output, screens } = runtime.parts
  const print = (text: string): void => void ingestion.onPtyData(stream.ptyId, text, Date.now())
  vi.spyOn(screens, 'serializeAuthoritativeTerminalBuffer').mockImplementation(
    async (_id, opts) => {
      const seq = output.outputSequences.of(stream.ptyId)
      print(whileImageIsTaken)
      const data = opts?.scrollbackRows ? SCREEN_WITH_HISTORY : SCREEN
      return { data, cols: 80, rows: 24, seq, source: 'headless' }
    }
  )
  const images = (): number =>
    events.filter((event) => Array.isArray(event) && event[1] === SCREEN_WITH_HISTORY).length
  stream.ackPendingOutputOverflowed = true
  return { ...connection, stream, print, images }
}

it('sends an image although more output comes in every turn than it reads', async () => {
  const { state, stream, print, images } = await openFlooded()
  void state.sendAckRecoverySnapshot(stream)
  for (let turn = 0; turn < 60; turn += 1) {
    print('\x1b]0;a\x07'.repeat(24 * 1024))
    await nextTurn()
  }
  expect(images()).toBe(1)
})

it('sends the next image, with history, when the viewer has the last one, not later and not before', async () => {
  const { state, stream, receive, images } = await openFlooded('x'.repeat(300 * 1024))
  void state.sendAckRecoverySnapshot(stream)
  const settle = async (): Promise<void> => {
    for (let turn = 0; turn < 30; turn += 1) {
      await nextTurn()
    }
  }
  for (let image = 1; image <= 5; image += 1) {
    await settle()
    expect(images()).toBe(image)
    receive(stream, TerminalStreamOpcode.Ack, { bytes: stream.ackInFlightBytes })
  }
})

it('makes no viewer that is up to date wait for flooded ones', async () => {
  const connection = connectionWithSixBytesOfCredit()
  const { state, runtime, events } = connection
  const { ingestion, output, screens } = runtime.parts
  vi.spyOn(screens, 'serializeAuthoritativeTerminalBuffer').mockImplementation(async (id) => ({
    data: id,
    cols: 80,
    rows: 24,
    seq: output.outputSequences.of(id),
    source: 'headless'
  }))
  for (const [index, size] of [300_000, 300_000, 300_000, 100].entries()) {
    const stream = await connection.open(index + 1)
    ingestion.onPtyData(stream.ptyId, 'x'.repeat(size), Date.now())
    stream.ackPendingOutputOverflowed = true
    void state.sendAckRecoverySnapshot(stream)
  }
  const images = (): unknown[] =>
    events.flatMap((event) =>
      Array.isArray(event) && String(event[1]).startsWith('term-') ? [event[1]] : []
    )
  await vi.waitFor(() => expect(images()).toHaveLength(4))
  expect(images()[0]).toBe('term-4')
})

it('shows the end of output that stopped before the next image with history, once for each image', async () => {
  const { state, stream, receive, events, images } = await openFlooded(
    `${'x'.repeat(300 * 1024)}\r\nthe end`
  )
  const ends = (): number =>
    events.filter((event) => Array.isArray(event) && /the end/.test(String(event[1]))).length
  const receiveImage = async (): Promise<void> => {
    for (let turn = 0; turn < 30; turn += 1) {
      await nextTurn()
    }
  }
  const now = vi.spyOn(performance, 'now').mockReturnValue(1_000)
  void state.sendAckRecoverySnapshot(stream)
  now.mockReturnValue(2_000)
  await receiveImage()
  expect([images(), ends()]).toEqual([1, 0])
  receive(stream, TerminalStreamOpcode.Ack, { bytes: stream.ackInFlightBytes })
  await receiveImage()
  expect([images(), ends()]).toEqual([2, 1])
  now.mockRestore()
})
