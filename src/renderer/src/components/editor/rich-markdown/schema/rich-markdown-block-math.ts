import { BlockMath } from '@tiptap/extension-mathematics'
import { MARKDOWN_MATH_KATEX_SETTINGS } from '#shared/markdown/markdown-math-rules'
import { registerMarkdownOutsideCodeTokenizerStart } from '../../markdown/source-scanning/markdown-tokenizer-start'
import { typesetMathOnceMounted } from './rich-markdown-inline-math'

const OPENS_AT_LINE_END = /^[ \t]*\n/
const CLOSES_AT_LINE_START = /\n[ \t]*$/
const REST_OF_LINE_IS_BLANK = /^[ \t]*(?:\n|$)/
const BLANK_LINE = /\n[ \t]*\n/
// A backtick in `\text{…}` is a quote mark, so it opens no code span over the closing `$$`.
const QUOTE_IN_BRACES = /\{[^{}]*`/
const INDENT = /^ {1,3}(?=\$\$)/

/** Marked cuts the paragraph here and saves the cut as a line break, so skip a `$$` that opens no formula. */
function findBlockMathStart(source: string, isInlineCode = (_position: number) => false): number {
  let position = source.indexOf('$$')
  while (position !== -1) {
    const close = source.indexOf('$', position + 2)
    if (close === -1) {
      return -1
    }
    if (close > position + 2 && source[close + 1] === '$') {
      let lineStart = position
      while (position - lineStart < 3 && source[lineStart - 1] === ' ') {
        lineStart--
      }
      if (source[lineStart - 1] === '\n') {
        return lineStart
      }
      const latex = source.slice(position + 2, close)
      if (
        !isInlineCode(position) &&
        (!isInlineCode(close) || QUOTE_IN_BRACES.test(latex)) &&
        // Two paragraphs that each mention `$$` hold no formula, unless the markers end and start lines.
        (!BLANK_LINE.test(latex) ||
          (OPENS_AT_LINE_END.test(latex) &&
            CLOSES_AT_LINE_START.test(latex) &&
            REST_OF_LINE_IS_BLANK.test(source.slice(close + 2))))
      ) {
        return position
      }
    }
    position = source.indexOf('$$', position + 2)
  }
  return -1
}

const tokenizer = BlockMath.config.markdownTokenizer

export const RichMarkdownBlockMath = BlockMath.extend({
  ...typesetMathOnceMounted,
  markdownTokenizer:
    tokenizer && typeof tokenizer !== 'function'
      ? {
          ...tokenizer,
          start: registerMarkdownOutsideCodeTokenizerStart('$$', findBlockMathStart, 1),
          tokenize: (source, tokens, lexer) => {
            const indent = INDENT.exec(source)?.[0] ?? ''
            const token = tokenizer.tokenize(source.slice(indent.length), tokens, lexer)
            return token && { ...token, raw: indent + token.raw }
          }
        }
      : tokenizer
}).configure({
  katexOptions: { ...MARKDOWN_MATH_KATEX_SETTINGS, displayMode: true, throwOnError: false }
})
