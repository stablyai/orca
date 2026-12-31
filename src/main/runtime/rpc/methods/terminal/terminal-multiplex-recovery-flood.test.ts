import { expect, it, vi } from 'vitest'
import { connectionWithSixBytesOfCredit } from './terminal-multiplex-connection-fixture'

const SCREEN = 'the screen'
const nextTurn = () => new Promise((resolve) => setImmediate(resolve))

async function openFlooded() {
  const connection = connectionWithSixBytesOfCredit()
  const { state, runtime, events } = connection
  state.ackTotalWindowBytes = 8 * 1024 * 1024
  const stream = await connection.open(1)
  const { ingestion, output, screens } = runtime.parts
  const print = (text: string): void => void ingestion.onPtyData(stream.ptyId, text, Date.now())
  vi.spyOn(screens, 'serializeAuthoritativeTerminalBuffer').mockImplementation(async () => {
    const seq = output.outputSequences.of(stream.ptyId)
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
