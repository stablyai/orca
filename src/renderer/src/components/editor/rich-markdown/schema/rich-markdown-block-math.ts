import { BlockMath } from '@tiptap/extension-mathematics'
import { MARKDOWN_MATH_KATEX_SETTINGS } from '../../../../../../shared/markdown/markdown-math-rules'
import { registerMarkdownOutsideCodeTokenizerStart } from '../../markdown/source-scanning/markdown-tokenizer-start'
import { typesetMathOnceMounted } from './rich-markdown-inline-math'

const FORMULA = /\$\$([^$]+)\$\$/y
const BLANK_LINE = /\n[ \t]*\n/
const INDENT = /^ {1,3}(?=\$\$)/

/**
 * Where display math ends the paragraph before it. Marked cuts the paragraph at this position, so a `$$` that opens
 * no formula (a shell PID, a price range) must not be reported: the cut would be saved as a line break.
 */
function findBlockMathStart(source: string): number {
  let position = source.indexOf('$$')
  while (position !== -1) {
    FORMULA.lastIndex = position
    const latex = FORMULA.exec(source)?.[1]
    if (latex !== undefined) {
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
