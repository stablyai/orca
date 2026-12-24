import { Terminal } from '@xterm/xterm'
import { expect, it } from 'vitest'
import { createTerminalDocumentScope } from '../document-scope'
import type { TerminalDocumentTerminal } from '../document-terminal-shape'
import { seedWordSelection } from './selection-range'

async function pressedSelection(output: string, col: number, row: number, cols = 10) {
  const term = new Terminal({ cols, rows: 6, allowProposedApi: true })
  await new Promise<void>((done) => term.write(output, done))
  const scope = createTerminalDocumentScope({
    postToHost: () => {},
    viewportRect: () => ({ left: 0, top: 0, width: 100, height: 60 })
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the page drives this same xterm Terminal through the narrow shape.
  scope.term = term as unknown as TerminalDocumentTerminal
  seedWordSelection(scope, col, row)
  return scope.sel
}

it('selects a whole wrapped word from any of its rows and stops at a real newline', async () => {
  // A 10-column terminal shows the link on rows 0-2, from column 4 to column 6.
  for (const [col, row] of [
    [5, 0],
    [2, 2]
  ]) {
    expect(
      await pressedSelection('see https://example.com/a/b now\r\nnext', col, row)
    ).toMatchObject({ anchor: { col: 4, row: 0 }, focus: { col: 6, row: 2 } })
  }
  expect(await pressedSelection('0123456789\r\nabc', 4, 0)).toMatchObject({
    anchor: { col: 0, row: 0 },
    focus: { col: 9, row: 0 }
  })
})

it('selects wrapped wide characters across the empty cell their wrap leaves', async () => {
  // The third character does not fit in column 4, so it wraps and leaves that cell empty.
  expect(await pressedSelection('中文中文', 0, 1, 5)).toMatchObject({
    anchor: { col: 0, row: 0 },
    focus: { col: 3, row: 1 }
  })
})
