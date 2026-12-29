import { createMarkdownTokenizerStart } from '../../markdown/source-scanning/markdown-tokenizer-start'
import type { Command, MarkdownToken, NodeViewRenderer } from '@tiptap/core'
import { NodeSelection } from '@tiptap/pm/state'
import { InlineMath } from '@tiptap/extension-mathematics'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import {
  MARKDOWN_MATH_KATEX_SETTINGS,
  dollarAmountWordScanner,
  isDollarAmount,
  rejectsSingleDollarClose,
  rejectsSingleDollarOpen
} from '../../../../../../shared/markdown/markdown-math-rules'

/** Transaction meta that opens the LaTeX field for the formula the transaction selects. */
export const EDIT_MATH_META = 'editMath'

/** Selects the first formula at or after `from` and opens its LaTeX field. */
export function editMathFrom(from: number): Command {
  return ({ tr }) => {
    let found = false
    tr.doc.nodesBetween(from, Math.min(from + 3, tr.doc.content.size), (node, pos) => {
      if (!found && (node.type.name === 'inlineMath' || node.type.name === 'blockMath')) {
        found = true
        tr.setSelection(NodeSelection.create(tr.doc, pos)).setMeta(EDIT_MATH_META, true)
      }
    })
    return found
  }
}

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
