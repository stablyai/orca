import { expect, it, vi } from 'vitest'
import { TERMINAL_MULTIPLEX_ACK_STREAM_INITIAL_WINDOW_BYTES } from '#shared/terminal/stream/terminal-multiplex-flow-control'
import { TerminalStreamOpcode } from '#shared/terminal/stream/terminal-stream-protocol'
import { standInOutputFrame } from '../../terminal/terminal-output-frame-chunks'
import type { TerminalMultiplexConnection } from './terminal-multiplex-connection'
import { connectionWithSixBytesOfCredit, isOutput } from './terminal-multiplex-connection-fixture'
import { continueBehindImage } from './terminal-multiplex-recovery-image'

const NOW = 1_000

function noteOutputSizes(state: TerminalMultiplexConnection): number[] {
  const sizes: number[] = []
  const { sendFrame } = state
  state.sendFrame = (id, opcode, payload, ...rest) => {
    sizes.push(isOutput(opcode) ? payload!.byteLength : 0)
    return sendFrame(id, opcode, payload, ...rest)
  }
  return sizes
}

it.each([
  ['bells', '\x07'],
  ['titles full of zeros', `\x1b]0;${'\0'.repeat(190_000)}\x07`],
  ['the largest titles that are kept', `\x1b]0;${'\0'.repeat(48 * 1024 - 2)}\x07`],
  ['the largest clipboard writes that are kept', `\x1b]52;c;${'A'.repeat(192 * 1024 - 5)}\x07`]
])('goes on after a flood of %s that the viewer was too slow for', async (_what, text) => {
  const { state, events, runtime, open, receive } = connectionWithSixBytesOfCredit()
  state.ackTotalWindowBytes = 2 * 1024 * 1024
  const stream = await open(1)
  const sizes = noteOutputSizes(state)
  let seq = 0
  vi.spyOn(runtime.parts.screens, 'serializeAuthoritativeTerminalBuffer').mockImplementation(
    async () => ({ data: 'image', cols: 80, rows: 24, seq, source: 'headless' })
  )
  const print = (output: string): void => {
    seq += output.length
    runtime.parts.ingestion.onPtyData(stream.ptyId, output, NOW)
    stream.outputBatcher.flush()
  }
  const flood = text.repeat(Math.ceil(1_200_000 / text.length))
  for (let start = 0; start < flood.length; start += 40_000) {
    print(flood.slice(start, start + 40_000))
  }
  for (let round = 0; round < 20; round++) {
    receive(stream, TerminalStreamOpcode.Ack, { bytes: stream.ackInFlightBytes })
    await vi.dynamicImportSettled()
  }
  print('\x07$ ready')

  expect(JSON.stringify(events.at(-1))).toContain('$ ready')
  expect(Math.max(...sizes)).toBeLessThan(TERMINAL_MULTIPLEX_ACK_STREAM_INITIAL_WINDOW_BYTES)
})

it('keeps the largest block behind the first image within the smallest window', async () => {
  const { state, readText, runtime, open } = connectionWithSixBytesOfCredit()
  state.ackTotalWindowBytes = 2 * 1024 * 1024
  const stream = await open(1)
  const sizes = noteOutputSizes(state)
  continueBehindImage(state, stream, {
    seq: 48 * 1024,
    numbering: runtime.parts.output.outputSequences.numberingOf(stream.ptyId),
    isFirst: true
  })
  const block = `\x1b]0;${'\0'.repeat(16 * 1024 - 8)}\x07`.padEnd(48 * 1024, '\0')
  runtime.parts.ingestion.onPtyData(stream.ptyId, block, NOW)
  stream.outputBatcher.flush()

  expect(readText).toEqual([block])
  expect(Math.max(...sizes)).toBeLessThan(TERMINAL_MULTIPLEX_ACK_STREAM_INITIAL_WINDOW_BYTES)
})

it('sends a frame larger than the whole window once nothing is in flight', async () => {
  const { state, events, open, receive } = connectionWithSixBytesOfCredit()
  const stream = await open(1)
  for (const text of ['abcdef', 'larger than the window', 'after it']) {
    state.queueOrSendOutput(stream, standInOutputFrame(text))
  }
  expect(events).toEqual([[1, 'abcdef']])

  receive(stream, TerminalStreamOpcode.Ack, { bytes: stream.ackInFlightBytes })
  expect(events).toEqual([
    [1, 'abcdef'],
    [1, 'larger than the window']
  ])
  receive(stream, TerminalStreamOpcode.Ack, { bytes: stream.ackInFlightBytes })
  expect(events.at(-1)).toEqual([1, 'after it'])
})
