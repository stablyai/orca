import { expect, it, vi } from 'vitest'
import { Terminal } from '@xterm/xterm'
import { SearchAddon } from '@xterm/addon-search'
import { safeFind } from './terminal-search-safe-find'
import { buildTerminalSearchOptions } from './terminal-search-options'

it('reports a half-typed regex as no results instead of throwing', () => {
  const terminal = new Terminal({ allowProposedApi: true })
  const searchAddon = new SearchAddon()
  terminal.loadAddon(searchAddon)
  const results: { resultIndex: number; resultCount: number }[] = []
  searchAddon.onDidChangeResults((event) => results.push(event))

  const found = safeFind(
    (term, options) => searchAddon.findNext(term, options),
    'foo(',
    buildTerminalSearchOptions({ caseSensitive: false, regex: true })
  )

  expect(found).toBe(false)
  expect(results).toEqual([{ resultIndex: -1, resultCount: 0 }])
  terminal.dispose()
})

it('finds either normal form and the characters as typed, but not part of a letter', async () => {
  const terminal = new Terminal({ allowProposedApi: true })
  // Selecting a match needs an opened terminal; the search itself does not.
  vi.spyOn(terminal, 'select').mockImplementation(() => {})
  const searchAddon = new SearchAddon()
  terminal.loadAddon(searchAddon)
  const screen =
    '\u1107\u1169\u1100\u1169.md 5\u212b \uf900\u00e9 \u1100\u1175\u11b7 \u00f6\u{10400}'
  await new Promise<void>((resolve) => terminal.write(screen, resolve))
  const find = (query: string): boolean =>
    safeFind(
      (term, options) => searchAddon.findNext(term, options),
      query,
      buildTerminalSearchOptions({ caseSensitive: false, regex: false })
    )

  expect(
    ['\ubcf4\uace0.md', '\u212b', '\u00e5', '\uf900\u00e9', '\u00f6\u{10428}', '\uae30'].map(find)
  ).toEqual([true, true, true, true, true, false])
  terminal.dispose()
})
