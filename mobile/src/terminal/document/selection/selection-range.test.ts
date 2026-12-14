import { Terminal } from '@xterm/xterm'
import { expect, it } from 'vitest'
import { createTerminalDocumentScope } from '../document-scope'
import type { TerminalDocumentTerminal } from '../document-terminal-shape'
import { seedWordSelection } from './selection-range'

async function pressedSelection(output: string, col: number, row: number, size = {}) {
  const term = new Terminal({ cols: 10, rows: 6, allowProposedApi: true, ...size })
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

it('stops at the first and last kept row when one long word fills the scrollback', async () => {
  const size = { cols: 4, rows: 2, scrollback: 1 }
  expect(await pressedSelection('a'.repeat(16), 1, 1, size)).toMatchObject({
    anchor: { col: 0, row: 0 },
    focus: { col: 3, row: 2 }
  })
})

it('stops at the row edge when the next row is a new line', async () => {
  expect(await pressedSelection('0123456789\r\nabc', 4, 0)).toMatchObject({
    anchor: { col: 0, row: 0 },
    focus: { col: 9, row: 0 }
  })
})

// The third character does not fit in column 4, so it wraps and leaves that cell empty.
it.each([0, 1])(
  'selects wrapped Chinese text across the empty last cell from row %i',
  async (row) => {
    expect(await pressedSelection('中文中文', 0, row, { cols: 5 })).toMatchObject({
      anchor: { col: 0, row: 0 },
      focus: { col: 3, row: 1 }
    })
  }
)
