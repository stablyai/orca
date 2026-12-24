import type { MarkdownToken } from '@tiptap/core'
import { InlineMath } from '@tiptap/extension-mathematics'
import {
  MARKDOWN_MATH_KATEX_SETTINGS,
  dollarAmountWordScanner,
  isDollarAmount,
  rejectsSingleDollarClose,
  rejectsSingleDollarOpen
} from '../../../../../../shared/markdown/markdown-math-rules'

/** Chat's single-dollar rule for Marked, so prices and shell variables stay text. */
export function tokenizeRichMarkdownInlineMath(src: string, tokens: readonly MarkdownToken[]) {
  const previous = tokens.at(-1)
  if (
    src[0] !== '$' ||
    src[1] === '$' ||
    rejectsSingleDollarOpen(previous?.raw?.at(-1), src[1]) ||
    // The tail of a `$` run never opens; an escaped `\$` is not part of a run.
    (previous?.type !== 'escape' && previous?.raw?.endsWith('$'))
  ) {
    return undefined
  }
  const isPriceProse = dollarAmountWordScanner()
  let escaped = false
  for (let end = 1; end < src.length; end++) {
    const char = src[end]
    if (char === '$' && !escaped) {
      const latex = src.slice(1, end)
      return rejectsSingleDollarClose(src[end - 1], src[end + 1]) || isDollarAmount(latex)
        ? undefined
        : // Untrimmed: the rule leaves no edge whitespace, and trimming is what glued `cost $300`.
          { type: 'inlineMath', raw: src.slice(0, end + 1), latex }
    }
    if (char === '`' || isPriceProse(char)) {
      return undefined
    }
    escaped = !escaped && char === '\\'
  }
  return undefined
}

export const RichMarkdownInlineMath = InlineMath.extend({
  markdownTokenizer: {
    name: 'inlineMath',
    level: 'inline',
    start: (src: string) => src.indexOf('$'),
    tokenize: tokenizeRichMarkdownInlineMath
  }
}).configure({
  katexOptions: { ...MARKDOWN_MATH_KATEX_SETTINGS, throwOnError: false }
})
