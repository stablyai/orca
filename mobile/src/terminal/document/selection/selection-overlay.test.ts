import { Terminal } from '@xterm/xterm'
import { expect, it } from 'vitest'
import { createTerminalDocumentScope } from '../document-scope'
import type { TerminalDocumentTerminal } from '../document-terminal-shape'
import { repositionOverlay } from './selection-overlay'
import { seedWordSelection } from './selection-range'

const element = () => ({ style: {}, offsetWidth: 0 }) as unknown as HTMLElement

// A word over rows 0-7 of a terminal that shows 4 rows of 15 px.
async function handlesAt(viewportY: number) {
  const term = new Terminal({ cols: 10, rows: 4, allowProposedApi: true })
  await new Promise<void>((done) => term.write(`${'a'.repeat(80)}\r\n\n\n\n\n`, done))
  const scope = createTerminalDocumentScope({
    postToHost: () => {},
    viewportRect: () => ({ left: 0, top: 0, width: 100, height: 60 })
  })
  scope.term = term as unknown as TerminalDocumentTerminal
  scope.handleStart = element()
  scope.handleEnd = element()
  scope.selMenu = element()
  scope.selMode = 'select'
  seedWordSelection(scope, 0, 3)
  term.scrollToLine(viewportY)
  repositionOverlay(scope)
  return [scope.handleStart.style, scope.handleEnd.style]
}

it('keeps both handles on screen when the selection runs past both edges', async () => {
  expect(await handlesAt(2)).toEqual([
    { left: '22px', top: '22px', visibility: 'visible' },
    { left: '78px', top: '38px', visibility: 'visible' }
  ])
})

it('hides both handles when the selection is scrolled off screen', async () => {
  expect((await handlesAt(9)).map((style) => style.visibility)).toEqual(['hidden', 'hidden'])
})
