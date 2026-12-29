import { createMarkdownTokenizerStart } from '../../markdown/source-scanning/markdown-tokenizer-start'
import type { Editor, JSONContent, MarkdownToken, NodeViewRenderer } from '@tiptap/core'
import { InlineMath } from '@tiptap/extension-mathematics'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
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

// These could end the bold, italic, strike or link around the formula.
const MARK_DELIMITER = /[*~[\]]/
// A tag is taken out of the text before formulas are read.
const HTML_TAG = /<[a-z/!?][^<]*>/i

/** Saves a typed `$x_1$` as typed, since it reopens as LaTeX, where an escape counts. */
export function keepTypedMathLiteral(editor: Editor): void {
  const manager = editor.markdown!
  // Depends on @tiptap/markdown's private text encoder; recheck on upgrade.
  const encode: (text: string, node: JSONContent, parentNode?: JSONContent) => string =
    manager['encodeTextForMarkdown'].bind(manager)
  manager['encodeTextForMarkdown'] = (
    text: string,
    node: JSONContent,
    parentNode?: JSONContent
  ): string => {
    let result = ''
    let textStart = 0
    let dollar = text.indexOf('$')
    while (dollar !== -1) {
      const before = { type: 'text', raw: text.slice(0, dollar) }
      const formula = tokenizeRichMarkdownInlineMath(text.slice(dollar), [before])?.raw
      const staysWhole =
        formula && !HTML_TAG.test(formula) && (!node.marks?.length || !MARK_DELIMITER.test(formula))
      if (staysWhole) {
        result += encode(text.slice(textStart, dollar), node, parentNode) + formula
        textStart = dollar + formula.length
      }
      dollar = text.indexOf('$', dollar + (formula?.length ?? 1))
    }
    return result + encode(text.slice(textStart), node, parentNode)
  }
}

let mathFontsRequested = false

/** A font that arrives after the first layout lays out the whole document again. */
function requestMathFonts(): void {
  // Web clients fetch fonts over the network, so they only get the ones a formula uses.
  if (mathFontsRequested || isWebClientLocation()) {
    return
  }
  mathFontsRequested = true
  document.fonts?.forEach((font) => {
    if (/^"?KaTeX_(?:Main|Math|AMS|Caligraphic|Size[1-4])"?$/.test(font.family)) {
      // A failed font falls back the same way it does without the early request.
      font.load().catch(() => {})
    }
  })
}

/** Tiptap rebuilds every node view when React mounts the editor, so typesetting before that is wasted. */
export const typesetMathOnceMounted = {
  addNodeView(this: { parent?: (() => NodeViewRenderer | null) | null }): NodeViewRenderer | null {
    const createView = this.parent?.()
    if (!createView) {
      return null
    }
    return (props) => {
      if ('contentComponent' in props.editor && props.editor.contentComponent) {
        return createView(props)
      }
      requestMathFonts()
      const dom = document.createElement('span')
      dom.textContent = props.node.attrs.latex
      return { dom }
    }
  }
}

export const RichMarkdownInlineMath = InlineMath.extend({
  ...typesetMathOnceMounted,
  markdownTokenizer: {
    name: 'inlineMath',
    level: 'inline',
    start: createMarkdownTokenizerStart('$'),
    tokenize: tokenizeRichMarkdownInlineMath
  }
}).configure({
  katexOptions: { ...MARKDOWN_MATH_KATEX_SETTINGS, throwOnError: false }
})
