import { expect, it, vi } from 'vitest'
import { TerminalStreamOpcode } from '#shared/terminal/stream/terminal-stream-protocol'
import { connectionWithSixBytesOfCredit } from './terminal-multiplex-connection-fixture'

const SCREEN = 'the screen'
const nextTurn = () => new Promise((resolve) => setImmediate(resolve))

async function openFlooded(whileImageIsTaken = '') {
  const connection = connectionWithSixBytesOfCredit()
  const { state, runtime, events } = connection
  state.ackTotalWindowBytes = 8 * 1024 * 1024
  const stream = await connection.open(1)
  const { ingestion, output, screens } = runtime.parts
  const print = (text: string): void => void ingestion.onPtyData(stream.ptyId, text, Date.now())
  vi.spyOn(screens, 'serializeAuthoritativeTerminalBuffer').mockImplementation(async () => {
    const seq = output.outputSequences.of(stream.ptyId)
    print(whileImageIsTaken)
    return { data: SCREEN, cols: 80, rows: 24, seq, source: 'headless' }
  })
  const images = (): number =>
    events.filter((event) => Array.isArray(event) && event[1] === SCREEN).length
  stream.ackPendingOutputOverflowed = true
  return { ...connection, stream, print, images }
}

it('sends an image although more output comes in every turn than it reads', async () => {
  const { state, stream, print, images } = await openFlooded()
  void state.sendAckRecoverySnapshot(stream)
  for (let turn = 0; turn < 60; turn += 1) {
    print('x'.repeat(64 * 1024))
    await nextTurn()
  }
  expect(images()).toBe(1)
})

it('sends the next image when the viewer has the last one, not later and not before', async () => {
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
