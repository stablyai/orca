import { BlockMath } from '@tiptap/extension-mathematics'
import { MARKDOWN_MATH_KATEX_SETTINGS } from '#shared/markdown/markdown-math-rules'
import { registerMarkdownOutsideCodeTokenizerStart } from '../../markdown/source-scanning/markdown-tokenizer-start'
import { typesetMathOnceMounted } from './rich-markdown-inline-math'

const FORMULA = /\$\$([^$]+)\$\$/y
// Nothing follows the opener on its line, and the closer has a line of its own.
const FORMULA_ON_OWN_LINES = /\$\$[ \t]*\n[^$]*\n[ \t]*\$\$[ \t]*(?:\n|$)/y
const BLANK_LINE = /\n[ \t]*\n/
// A backtick in `\text{…}` is a quote mark, so it opens no code span over the closing `$$`.
const QUOTE_IN_BRACES = /\{[^{}]*`/
const INDENT = /^ {1,3}(?=\$\$)/

function matchAt(pattern: RegExp, source: string, position: number): RegExpExecArray | null {
  pattern.lastIndex = position
  return pattern.exec(source)
}

/** Marked cuts the paragraph here and saves the cut as a line break, so skip a `$$` that opens no formula. */
function findBlockMathStart(source: string, isInlineCode = (_position: number) => false): number {
  let position = source.indexOf('$$')
  while (position !== -1) {
    const formula = matchAt(FORMULA, source, position)
    if (formula) {
      let lineStart = position
      while (position - lineStart < 3 && source[lineStart - 1] === ' ') {
        lineStart--
      }
      if (source[lineStart - 1] === '\n') {
        return lineStart
      }
      const [raw, latex] = formula
      if (
        !isInlineCode(position) &&
        (!isInlineCode(position + raw.length - 2) || QUOTE_IN_BRACES.test(latex)) &&
        // Two paragraphs that each mention `$$` hold no formula.
        (!BLANK_LINE.test(latex) || matchAt(FORMULA_ON_OWN_LINES, source, position))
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
