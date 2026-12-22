import { Terminal } from '@xterm/xterm'
import { afterEach, expect, it, vi } from 'vitest'
import { setDimDirListingSizes } from './dir-listing-size-dim'
import { createTerminalDocumentScope } from './document-scope'
import type { TerminalDocumentTerminal } from './document-terminal-shape'

afterEach(() => vi.unstubAllGlobals())

/** The text under each dim, read back from the cells it covers. */
async function dimmedText(output: string, scrollUp = 0): Promise<string[]> {
  const frames: (() => void)[] = []
  vi.stubGlobal('requestAnimationFrame', (run: () => void) => frames.push(run))
  const term = new Terminal({ cols: 40, rows: 4, allowProposedApi: true })
  await new Promise<void>((done) => term.write(output, done))
  term.scrollLines(-scrollUp)
  const register = vi.spyOn(term, 'registerDecoration')
  const scope = createTerminalDocumentScope({
    postToHost: () => {},
    viewportRect: () => ({ left: 0, top: 0, width: 100, height: 60 })
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the page drives this same xterm Terminal through the narrow shape.
  scope.term = term as unknown as TerminalDocumentTerminal
  setDimDirListingSizes(scope, true)
  frames.forEach((run) => run())
  return register.mock.calls.map(([{ marker, x = 0, width = 0 }]) =>
    term.buffer.active.getLine(marker.line)!.translateToString(false, x, x + width)
  )
}

it('dims exactly the size after unwritten padding and wide characters', async () => {
  expect(await dimmedText('a.ts\u001b[12C1.4K\r\n한글.md  738B\r\nplain text')).toEqual([
    '1.4K',
    '738B'
  ])
})

it('dims the rows on screen while the reader is scrolled up', async () => {
  const listing = 'old.log  9M\r\nnotes\r\nnotes\r\nnotes\r\nnew.log  2G\r\nend'
  expect(await dimmedText(listing)).toEqual(['2G'])
  expect(await dimmedText(listing, 2)).toEqual(['9M'])
})
