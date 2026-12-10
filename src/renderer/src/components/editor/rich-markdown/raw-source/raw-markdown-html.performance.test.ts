// An escaped backtick leaves a lone run with no closer, and each one must not rescan its paragraph.
import { afterEach, expect, it, vi } from 'vitest'
import { encodeRawMarkdownHtmlForRichEditor } from './raw-markdown-html'
import { createRichMarkdownEditorCodec } from '../document/rich-markdown-source-transport'

afterEach(() => {
  vi.restoreAllMocks()
})

it.each([20_000, 40_000])('searches %i escaped backtick runs for closers linearly', (runs) => {
  const source = '\\``'.repeat(runs)
  const codec = createRichMarkdownEditorCodec()
  const indexOf = String.prototype.indexOf
  let closerSearches = 0
  vi.spyOn(String.prototype, 'indexOf').mockImplementation(function (
    this: string,
    search: string,
    position?: number
  ) {
    if (/^`+$/.test(search)) {
      closerSearches += 1
      if (closerSearches >= runs * 2) {
        throw new Error('closer search is no longer linear')
      }
    }
    return indexOf.call(this, search, position)
  })

  expect(encodeRawMarkdownHtmlForRichEditor(source, codec)).toBe(source)
  expect(closerSearches).toBeLessThan(runs * 2)
})
