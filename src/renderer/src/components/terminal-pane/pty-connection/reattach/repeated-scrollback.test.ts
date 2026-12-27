import { Terminal } from '@xterm/xterm'
import { expect, it } from 'vitest'
import { dropRepeatedScrollback, readHistoryRows } from './repeated-scrollback'

const GRID = { cols: 20, rows: 2, scrollback: 4 }

async function rowsAfterRestore(paneRows: string[], savedRows: string[]): Promise<string[]> {
  const terminal = new Terminal({ ...GRID, allowProposedApi: true })
  const write = (rows: string[]): Promise<void> =>
    new Promise((done) => terminal.write(rows.join('\r\n'), done))
  await write(paneRows)
  await write(['\x1b[2J\x1b[H'])
  dropRepeatedScrollback(terminal, await readHistoryRows(savedRows.join('\r\n'), GRID))
  await write(savedRows)
  const { normal } = terminal.buffer
  return Array.from({ length: normal.length }, (_, row) =>
    normal.getLine(row)!.translateToString(true)
  )
}

it('shows restored lines once and never at the cost of a line only the pane has', async () => {
  const pane = ['1', '2', '3', '4', '5', '6']
  // The saved history reaches further back than the pane.
  expect(await rowsAfterRestore(['2', '3', '4', '5'], ['1', '2', '3', '4', '5'])).toEqual([
    '1',
    '2',
    '3',
    '4',
    '5'
  ])
  // It holds only the newest lines of a pane whose scrollback is full.
  expect(await rowsAfterRestore(pane, ['4', '5', '6'])).toEqual(pane)
  // It lacks `3`, so the pane's copy stays.
  expect(await rowsAfterRestore(['2', '3', '4', '5'], ['2', '4', '5'])).toEqual([
    '2',
    '3',
    '2',
    '4',
    '5'
  ])
})
