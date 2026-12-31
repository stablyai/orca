import { BlockMath } from '@tiptap/extension-mathematics'
import { MARKDOWN_MATH_KATEX_SETTINGS } from '#shared/markdown/markdown-math-rules'
import { registerMarkdownOutsideCodeTokenizerStart } from '../../markdown/source-scanning/markdown-tokenizer-start'
import { typesetMathOnceMounted } from './rich-markdown-inline-math'

const FORMULA = /\$\$([^$]+)\$\$/y
const BLANK_LINE = /\n[ \t]*\n/
// A backtick in `\text{…}` is a quote mark, so it opens no code span over the closing `$$`.
const QUOTE_IN_BRACES = /\{[^{}]*`/
const INDENT = /^ {1,3}(?=\$\$)/

/** Marked cuts the paragraph here and saves the cut as a line break, so skip a `$$` that opens no formula. */
function findBlockMathStart(source: string, isInlineCode = (_position: number) => false): number {
  let position = source.indexOf('$$')
  while (position !== -1) {
    FORMULA.lastIndex = position
    const latex = isInlineCode(position) ? undefined : FORMULA.exec(source)?.[1]
    if (
      latex !== undefined &&
      (!isInlineCode(FORMULA.lastIndex - 2) || QUOTE_IN_BRACES.test(latex))
    ) {
      const lineBreak = source.lastIndexOf('\n', position)
      if (lineBreak !== -1 && /^ {0,3}$/.test(source.slice(lineBreak + 1, position))) {
        return lineBreak + 1
      }
      // Mid-line, both markers belong to one paragraph; two paragraphs that each mention `$$` hold no formula.
      if (!BLANK_LINE.test(latex)) {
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
