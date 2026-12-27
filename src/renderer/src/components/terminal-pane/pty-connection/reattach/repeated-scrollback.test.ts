import { Terminal } from '@xterm/headless'
import type { Terminal as PaneTerminal } from '@xterm/xterm'
import { expect, it } from 'vitest'
import { dropRepeatedScrollback } from './repeated-scrollback'

async function rowsAfterRestore(paneRows: string[], savedRows: string[]): Promise<string[]> {
  const terminal = new Terminal({ cols: 20, rows: 2, scrollback: 100, allowProposedApi: true })
  await new Promise<void>((done) => terminal.write(paneRows.join('\r\n'), done))
  const olderRows = terminal.buffer.normal.baseY
  await new Promise<void>((done) => terminal.write(`\x1b[2J\x1b[H${savedRows.join('\r\n')}`, done))
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the headless terminal has the same buffer and options.
  dropRepeatedScrollback(terminal as unknown as PaneTerminal, olderRows)
  expect(terminal.options.scrollback).toBe(100)
  const { normal } = terminal.buffer
  return Array.from({ length: normal.length }, (_, row) =>
    normal.getLine(row)!.translateToString(true)
  )
}

it('drops repeated scrollback only when the saved history holds all of it', async () => {
  // The first two rows had scrolled off the pane; the last two were on its screen.
  const pane = ['one', 'two', 'three', 'four']
  expect(await rowsAfterRestore(pane, ['zero', 'one', 'two', 'three', 'four'])).toEqual([
    'zero',
    'one',
    'two',
    'three',
    'four'
  ])
  // Without `two` in the saved history, the pane's own copy is the only one.
  expect(await rowsAfterRestore(pane, ['one', 'three', 'four'])).toEqual([
    'one',
    'two',
    'one',
    'three',
    'four'
  ])
})
