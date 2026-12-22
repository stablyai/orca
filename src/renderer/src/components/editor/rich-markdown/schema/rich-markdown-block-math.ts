import { BlockMath } from '@tiptap/extension-mathematics'
import { MARKDOWN_MATH_KATEX_SETTINGS } from '../../../../../../shared/markdown/markdown-math-rules'
import { registerMarkdownLookbehindTokenizerStart } from '../../markdown/source-scanning/markdown-tokenizer-start'

const FORMULA = /\$\$([^$]+)\$\$/y
const BLANK_LINE = /\n[ \t]*\n/

/**
 * Where display math ends the paragraph before it. Marked cuts the paragraph at this position, so a `$$` that opens
 * no formula (a shell PID, a price range) must not be reported: the cut would be saved as a line break.
 */
function findBlockMathStart(source: string): number {
  let position = source.indexOf('$$')
  while (position !== -1) {
    FORMULA.lastIndex = position
    const latex = FORMULA.exec(source)?.[1]
    // Mid-line, both markers belong to one paragraph; two paragraphs that each mention `$$` hold no formula.
    if (latex !== undefined && (source[position - 1] === '\n' || !BLANK_LINE.test(latex))) {
      return position
    }
    position = source.indexOf('$$', position + 2)
  }
  return -1
}

const tokenizer = BlockMath.config.markdownTokenizer

export const RichMarkdownBlockMath = BlockMath.extend({
  markdownTokenizer:
    tokenizer && typeof tokenizer !== 'function'
      ? {
          ...tokenizer,
          start: registerMarkdownLookbehindTokenizerStart('$$', findBlockMathStart, 1)
        }
      : tokenizer
}).configure({
  katexOptions: { ...MARKDOWN_MATH_KATEX_SETTINGS, displayMode: true, throwOnError: false }
})
