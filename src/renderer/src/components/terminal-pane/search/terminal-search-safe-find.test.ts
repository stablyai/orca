import { expect, it } from 'vitest'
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
