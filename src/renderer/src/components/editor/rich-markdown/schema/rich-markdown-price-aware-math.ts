import type { MarkdownToken } from '@tiptap/core'
import { InlineMath } from '@tiptap/extension-mathematics'
import {
  isDollarAmount,
  isMathDelimiterSpace
} from '../../../../../../shared/markdown/markdown-math-rules'

const base = InlineMath.config.markdownTokenizer
// Marked scans shorter suffixes of one inline list. Keep the second price from swallowing later math.
const priceStart = new WeakMap<MarkdownToken[], number>()

function isPriceProse(body: string, next: string): boolean {
  return (
    /[\d\p{L}\\]/u.test(next) &&
    isDollarAmount(body) &&
    (/\p{L}{2}/u.test(body) || /^[\d., \t]+$/.test(body))
  )
}

export const PriceAwareInlineMath = InlineMath.extend({
  markdownTokenizer:
    base && typeof base !== 'function'
      ? {
          ...base,
          tokenize(src, tokens, lexer) {
            const token = base.tokenize(src, tokens, lexer)
            const raw = token?.raw
            // Tiptap trims the space in "$5 and $10" on save. Preserve TeX and compact delimiters.
            if (!raw || !isMathDelimiterSpace(raw.at(-2)) || /[\\^_]/.test(raw)) {
              return token
            }
            const next = src.charAt(raw.length)
            if (priceStart.get(tokens) !== src.length && !isPriceProse(raw.slice(1, -1), next)) {
              return token
            }
            if (/\d/.test(next)) {
              priceStart.set(tokens, src.length - raw.length + 1)
            }
            return undefined
          }
        }
      : base
})
