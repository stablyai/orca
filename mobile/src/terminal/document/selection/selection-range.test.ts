import { Terminal } from '@xterm/xterm'
import { expect, it } from 'vitest'
import { createTerminalDocumentScope } from '../document-scope'
import type { TerminalDocumentTerminal } from '../document-terminal-shape'
import { seedWordSelection } from './selection-range'

async function pressedSelection(output: string, col: number, row: number) {
  const term = new Terminal({ cols: 10, rows: 6, allowProposedApi: true })
  await new Promise<void>((done) => term.write(output, done))
  const scope = createTerminalDocumentScope({
    postToHost: () => {},
    viewportRect: () => ({ left: 0, top: 0, width: 100, height: 60 })
  })
  scope.term = term as unknown as TerminalDocumentTerminal
  seedWordSelection(scope, col, row)
  return scope.sel
}

// A 10-column terminal shows the link on rows 0-2, from column 4 to column 6.
it.each([
  ['first', 5, 0],
  ['middle', 3, 1],
  ['last', 2, 2]
])('selects a whole wrapped link when its %s row is pressed', async (_row, col, row) => {
  expect(await pressedSelection('see https://example.com/a/b now\r\nnext', col, row)).toMatchObject(
    { anchor: { col: 4, row: 0 }, focus: { col: 6, row: 2 } }
  )
})

it('stops at the row edge when the next row is a new line', async () => {
  expect(await pressedSelection('0123456789\r\nabc', 4, 0)).toMatchObject({
    anchor: { col: 0, row: 0 },
    focus: { col: 9, row: 0 }
  })
})
