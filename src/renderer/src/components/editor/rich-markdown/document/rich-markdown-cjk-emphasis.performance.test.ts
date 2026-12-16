// PR #71294: unmasking the CJK after each opener must not copy the whole paragraph per opener.
import { Tokenizer } from 'marked'
import { afterEach, expect, it, vi } from 'vitest'
import { maskCjkBesidePunctuatedAsterisks } from './rich-markdown-cjk-emphasis'
import { createTiptapMarkedFacade } from './tiptap-marked-facade'

afterEach(() => {
  vi.restoreAllMocks()
})

it.each([1_000, 4_000])('copies a bounded masked tail for each of %i CJK openers', (openers) => {
  const source = '：**不**要'.repeat(openers)
  const lexerMask = maskCjkBesidePunctuatedAsterisks(source)
  const emStrong = Tokenizer.prototype.emStrong
  let copiedChars = 0
  vi.spyOn(Tokenizer.prototype, 'emStrong').mockImplementation(function (
    this: Tokenizer,
    src: string,
    maskedSrc: string,
    prevChar?: string
  ) {
    if (maskedSrc !== lexerMask) {
      copiedChars += maskedSrc.length
    }
    return emStrong.call(this, src, maskedSrc, prevChar)
  })

  const marked = createTiptapMarkedFacade()
  let strong = 0
  marked.walkTokens(marked.lexer(source), (token) => {
    strong += token.type === 'strong' ? 1 : 0
  })

  expect(strong).toBe(openers)
  expect(copiedChars).toBeLessThan(source.length * 4)
})
