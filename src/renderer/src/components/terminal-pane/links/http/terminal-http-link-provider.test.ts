import { describe, expect, it } from 'vitest'
import { createTerminalHttpLinkProvider } from './terminal-http-link-provider'

function linksOnRow(lines: string[], row: number) {
  const terminal = {
    buffer: {
      active: {
        getLine(index: number) {
          const text = lines[index]
          return text === undefined
            ? undefined
            : {
                isWrapped: index > 0,
                length: text.length,
                translateToString: () => text
              }
        }
      }
    }
  }
  const provider = createTerminalHttpLinkProvider(terminal, { activate: () => {} }, false)
  return new Promise((resolve) => provider.provideLinks(row, resolve))
}

describe('terminal HTTP link provider', () => {
  it('covers a nested URL across native wrapped rows without including the prose closer', async () => {
    const rows = ['(see https://example.com/a_(b_', '(c)))']
    const expected = {
      text: 'https://example.com/a_(b_(c))',
      range: { start: { x: 6, y: 1 }, end: { x: 4, y: 2 } }
    }
    for (const row of [1, 2]) {
      expect(await linksOnRow(rows, row)).toMatchObject([expected])
    }
  })

  it.each(['', 'https://example.com/a_(b)', 'https://example.com/a_(b_(c)'])(
    'leaves non-nested links to WebLinksAddon: %s',
    async (line) => {
      expect(await linksOnRow([line], 1)).toBeUndefined()
    }
  )
})
