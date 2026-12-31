import { BlockMath } from '@tiptap/extension-mathematics'
import { MARKDOWN_MATH_KATEX_SETTINGS } from '#shared/markdown/markdown-math-rules'
import { registerMarkdownOutsideCodeTokenizerStart } from '../../markdown/source-scanning/markdown-tokenizer-start'
import { typesetMathOnceMounted } from './rich-markdown-inline-math'

// A backtick in `\text{…}` is a quote mark, so it opens no code span over the closing `$$`.
const QUOTE_IN_BRACES = /\{[^{}]*`/
const INDENT = /^ {1,3}(?=\$\$)/

function findLineStart(source: string, position: number): number | undefined {
  let lineStart = position
  while (position - lineStart < 3 && source[lineStart - 1] === ' ') {
    lineStart--
  }
  return source[lineStart - 1] === '\n' ? lineStart : undefined
}

/** Marked cuts the paragraph here and saves the cut as a line break, so skip a `$$` that opens no formula. */
function findBlockMathStart(source: string, isInlineCode = (_position: number) => false): number {
  let position = source.indexOf('$$')
  while (position !== -1) {
    const close = source.indexOf('$', position + 2)
    if (close === -1) {
      return -1
    }
    if (close > position + 2 && source[close + 1] === '$') {
      const lineStart = findLineStart(source, position)
      if (lineStart !== undefined) {
        return lineStart
      }
      const openerInCode = isInlineCode(position)
      const closerInCode = isInlineCode(close)
      if (
        closerInCode &&
        (findLineStart(source, close) !== undefined ||
          (openerInCode && /^[ \t]*\n/.test(source.slice(position + 2, close))))
      ) {
        return position
      }
      if (
        !openerInCode &&
        (!closerInCode || QUOTE_IN_BRACES.test(source.slice(position + 2, close)))
      ) {
        return position
      }
    }
    position = source.indexOf('$$', close === position + 2 ? position + 1 : position + 2)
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
