import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { init, LiveTokenizer, tokenNames } from '@pierre/highlights/core'
import { expect, it, vi } from 'vitest'
import { readMarkdownLineTokens } from './markdown-pierre-tokens'
import { MINIMAL_THEME } from './pierre-token-provider'

// #69587 made each table pipe search the remaining row for a blockquote marker.
it('keeps blockquote searches within punctuation spans on wide Markdown rows', () => {
  const wasmPath = createRequire(import.meta.url).resolve('@pierre/highlights/highlights.wasm')
  init(new WebAssembly.Module(readFileSync(wasmPath)))
  const row = `${'|abc'.repeat(500)}|`
  const tokenizer = new LiveTokenizer({
    lang: 'markdown',
    theme: MINIMAL_THEME,
    code: `${row}\n${'|---'.repeat(500)}|\n${row}`
  })
  const indexOf = String.prototype.indexOf
  let suffixRange = 0
  const spy = vi.spyOn(String.prototype, 'indexOf').mockImplementation(function (
    this: string,
    search,
    start = 0
  ) {
    if (this.valueOf() === row && search === '>') {
      suffixRange += row.length - start
    }
    return indexOf.call(this, search, start)
  })
  try {
    const tokens = readMarkdownLineTokens(tokenizer, 2, row, tokenNames)
    expect(tokens).toHaveLength(1001)
    expect(tokens.at(-2)).toEqual({ startIndex: 1997, scopes: 'md.text.html.markdown' })
    expect(suffixRange).toBe(0)
  } finally {
    spy.mockRestore()
    tokenizer.dispose()
  }
})
