import { Terminal } from '@xterm/headless'
import { expect, it } from 'vitest'
import { dropRepeatedOldRows } from './repeated-old-rows'

const lines = (from: number, to: number): string =>
  Array.from({ length: to - from + 1 }, (_, index) => `line ${from + index}\r\n`).join('')

/** The numbered lines left after a pane that held `pane` wakes and is painted with `saved`. */
async function wake(pane: string, saved: string): Promise<{ left: number[]; limit?: number }> {
  const terminal = new Terminal({ cols: 40, rows: 10, scrollback: 500, allowProposedApi: true })
  const write = (data: string): Promise<void> =>
    new Promise((resolve) => terminal.write(data, resolve))
  await write(`${pane}\x1b[2J\x1b[H`)
  const seam = terminal.registerMarker()
  await write(saved)
  dropRepeatedOldRows(terminal, seam)
  const buffer = terminal.buffer.active
  const left = Array.from({ length: buffer.length }, (_, row) =>
    /^line (\d+)$/.exec(buffer.getLine(row)!.translateToString(true))
  ).flatMap((match) => (match ? [Number(match[1])] : []))
  return { left, limit: terminal.options.scrollback }
}
const range = (from: number, to: number): number[] =>
  Array.from({ length: to - from + 1 }, (_, index) => from + index)

it('drops old rows only when the saved text holds every one of them', async () => {
  // Includes output the hidden pane missed.
  expect(await wake(lines(1, 100), lines(1, 150))).toEqual({ left: range(1, 150), limit: 500 })

  // The pane has as many rows as a short save, but older ones that the save lost.
  const short = await wake(lines(1, 100), lines(60, 200))
  expect(new Set(short.left)).toEqual(new Set([...range(1, 91), ...range(60, 200)]))
})
