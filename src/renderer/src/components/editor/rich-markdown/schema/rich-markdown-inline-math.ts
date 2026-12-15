import { InlineMath } from '@tiptap/extension-mathematics'
import {
  MARKDOWN_MATH_KATEX_SETTINGS,
  dollarAmountWordScanner,
  isDollarAmount,
  rejectsSingleDollarClose,
  rejectsSingleDollarOpen
} from '../../../../../../shared/markdown/markdown-math-rules'
import { registerMarkdownLookbehindTokenizerStart } from '../../markdown/source-scanning/markdown-tokenizer-start'

export function findRichMarkdownInlineMathStart(src: string): number {
  if (!src.includes('$')) {
    return -1
  }
  let i = 0
  while (i < src.length) {
    if (src[i] === '\\') {
      i += 2
      continue
    }
    if (src[i] !== '$') {
      i++
      continue
    }
    if (src[i + 1] !== '$') {
      return i
    }
    while (src[i] === '$') {
      i++
    }
  }
  return -1
}

export function tokenizeRichMarkdownInlineMath(src: string) {
  if (src[0] !== '$' || src[1] === '$' || rejectsSingleDollarOpen(src[1])) {
    return undefined
  }
  const isPriceProse = dollarAmountWordScanner()
  let escaped = false
  for (let i = 1; i < src.length; i++) {
    const ch = src[i]
    if (!escaped && ch === '`') {
      return undefined
    }
    if (!escaped && ch === '$') {
      if (src[i + 1] === '$') {
        return undefined
      }
      const body = src.slice(1, i)
      if (
        body.length === 0 ||
        rejectsSingleDollarClose(src[i - 1], src[i + 1]) ||
        isDollarAmount(body)
      ) {
        return undefined
      }
      return { type: 'inlineMath', raw: src.slice(0, i + 1), latex: body.trim() }
    }
    if (isPriceProse(ch)) {
      return undefined
    }
    escaped = !escaped && ch === '\\'
  }
  return undefined
}

export function createRichMarkdownInlineMathExtension() {
  return InlineMath.extend({
    markdownTokenizer: {
      name: 'inlineMath',
      level: 'inline',
      start: registerMarkdownLookbehindTokenizerStart('$', findRichMarkdownInlineMathStart, 1),
      tokenize: tokenizeRichMarkdownInlineMath
    }
  }).configure({
    katexOptions: { ...MARKDOWN_MATH_KATEX_SETTINGS, throwOnError: false }
  })
}
