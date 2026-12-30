import { createMarkdownTokenizerStart } from '../../markdown/source-scanning/markdown-tokenizer-start'
import type { JSONContent, MarkdownToken, NodeViewRenderer } from '@tiptap/core'
import { InlineMath } from '@tiptap/extension-mathematics'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import {
  MARKDOWN_MATH_KATEX_SETTINGS,
  dollarAmountWordScanner,
  isDollarAmount,
  rejectsSingleDollarClose,
  rejectsSingleDollarOpen
} from '../../../../../../shared/markdown/markdown-math-rules'
import type { EncodeText } from './rich-markdown-prose-entities'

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
      return rejectsSingleDollarClose(latex, src, end, previous?.raw?.at(-1)) ||
        isDollarAmount(latex)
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
// Read before formulas: HTML from a `<` on, a `[[link]]`, and a list or heading on a new line.
const READ_BEFORE_MATH = /<[a-z/!?]|\[\[|\n/i

/** Saves a typed `$x_1$` as typed, since it reopens as LaTeX, where an escape counts. */
export function keepTypedMathLiteral(encode: EncodeText): EncodeText {
  const childIndexes = new WeakMap<JSONContent, Map<JSONContent, number>>()
  const touchesMath = (offset: -1 | 1, node: JSONContent, parentNode?: JSONContent): boolean => {
    // Marked text has its delimiter in between.
    if (!parentNode?.content || node.marks?.length) {
      return false
    }
    let indexes = childIndexes.get(parentNode)
    if (!indexes) {
      indexes = new Map(parentNode.content.map((child, index) => [child, index]))
      childIndexes.set(parentNode, indexes)
    }
    const index = indexes.get(node)
    return index !== undefined && parentNode.content[index + offset]?.type === 'inlineMath'
  }
  return (text, node, parentNode) => {
    const encoded = encode(text, node, parentNode)
    let dollar = encoded === text ? -1 : text.indexOf('$')
    let result = ''
    let proseStart = 0
    while (dollar !== -1) {
      const stop = findMathStop(text, dollar + 1)
      // A `$$` reads as display math first, which cuts the formula open.
      const next =
        stop === text.length - 1 && touchesMath(1, node, parentNode) ? '$' : text[stop + 1]
      // Every `$` skipped before a stop is escaped and stays prose, so no text is scanned twice.
      if (
        text[stop] !== '$' ||
        next === '$' ||
        rejectsSingleDollarClose(text.slice(dollar + 1, stop), text, stop, text[dollar - 1])
      ) {
        dollar = text.indexOf('$', stop)
        continue
      }
      const raw = dollar === 0 && touchesMath(-1, node, parentNode) ? '$' : text.slice(0, dollar)
      const before = { type: 'text', raw }
      const latex = tokenizeRichMarkdownInlineMath(text.slice(dollar), [before])?.latex
      if (
        latex &&
        !READ_BEFORE_MATH.test(latex) &&
        !(node.marks?.length && MARK_DELIMITER.test(latex))
      ) {
        // Each `$` stays with the prose, whose encoding depends on its neighbors.
        result += encode(text.slice(proseStart, dollar + 1), node, parentNode) + latex
        proseStart = stop
      }
      dollar = text.indexOf('$', latex ? stop + 1 : stop)
    }
    return proseStart === 0 ? encoded : result + encode(text.slice(proseStart), node, parentNode)
  }
}

/** The first `$` or backtick that ends a formula; an escaped `$` does not. */
function findMathStop(text: string, from: number): number {
  let index = from
  while (index < text.length && text[index] !== '$' && text[index] !== '`') {
    index += text[index] === '\\' && text[index + 1] !== '`' ? 2 : 1
  }
  return index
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
