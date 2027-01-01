import { createMarkdownTokenizerStart } from '../../markdown/source-scanning/markdown-tokenizer-start'
import type { Command, JSONContent, MarkdownToken, NodeViewRenderer } from '@tiptap/core'
import { NodeSelection } from '@tiptap/pm/state'
import { InlineMath } from '@tiptap/extension-mathematics'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import {
  MARKDOWN_MATH_KATEX_SETTINGS,
  dollarAmountWordScanner,
  isDollarAmount,
  rejectsSingleDollarClose,
  singleDollarRejection,
  rejectsSingleDollarOpen
} from '#shared/markdown/markdown-math-rules'
import { TRANSPORT_PREFIX } from '../document/rich-markdown-source-transport'
import { paragraphInlineTokens } from './rich-markdown-paragraph-tokens'
import type { EncodeText } from './rich-markdown-prose-entities'

/** Transaction meta that opens the LaTeX field for the formula the transaction selects. */
export const EDIT_MATH_META = 'editMath'

/** Selects the first formula of this type at or after `from` and opens its LaTeX field. */
export function editMathFrom(type: 'inlineMath' | 'blockMath', from: number): Command {
  return ({ tr }) => {
    let found = false
    tr.doc.nodesBetween(from, Math.min(from + 3, tr.doc.content.size), (node, pos) => {
      if (!found && node.type.name === type) {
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
      // In a paragraph, a `$$` run closes no single-dollar formula, as in chat.
      return (src[end + 1] === '$' && paragraphInlineTokens.has(tokens)) ||
        rejectsSingleDollarClose(latex, src, end, previous?.raw?.at(-1)) ||
        isDollarAmount(latex)
        ? undefined
        : // Untrimmed: the rule leaves no edge whitespace, and trimming is what glued `cost $300`.
          { type: 'inlineMath', raw: src.slice(0, end + 1), latex }
    }
    // Raw HTML and doc links are read before formulas, as in READ_BEFORE_MATH.
    if (
      char === '`' ||
      (char === '[' && src.startsWith(TRANSPORT_PREFIX, end)) ||
      isPriceProse(char)
    ) {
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
  const sibling = (offset: -1 | 1, node: JSONContent, parentNode?: JSONContent) => {
    // Marked text has its delimiter in between.
    if (!parentNode?.content || node.marks?.length) {
      return undefined
    }
    let indexes = childIndexes.get(parentNode)
    if (!indexes) {
      indexes = new Map(parentNode.content.map((child, index) => [child, index]))
      childIndexes.set(parentNode, indexes)
    }
    const index = indexes.get(node)
    return index === undefined ? undefined : parentNode.content[index + offset]
  }
  return (text, node, parentNode) => {
    const encoded = encode(text, node, parentNode)
    let dollar = encoded === text ? -1 : text.indexOf('$')
    let result = ''
    let proseStart = 0
    while (dollar !== -1) {
      const stop = findMathStop(text, dollar + 1)
      const body = text.slice(dollar + 1, stop)
      const after = stop === text.length - 1 ? sibling(1, node, parentNode) : undefined
      // On reopen an adjacent node adds a delimiter, and emphasis may start a variable name.
      const source =
        after?.text && after.marks?.some((m) => m.type === 'bold' || m.type === 'italic')
          ? `${text}*${after.text}`
          : after
            ? `${text} `
            : text
      // Every `$` skipped before a stop is escaped and stays prose, so no text is scanned twice.
      if (
        text[stop] !== '$' ||
        after?.type === 'inlineMath' ||
        text[stop + 1] === '$' ||
        rejectsSingleDollarClose(body, source, stop, text[dollar - 1]) ||
        // Prose punctuation after the closer reopens with a leading escape.
        (/[`*_[\]~]/.test(text[stop + 1] ?? '') &&
          singleDollarRejection(body, '\\', text[dollar - 1]) === true)
      ) {
        dollar = text.indexOf('$', stop)
        continue
      }
      const raw =
        dollar === 0 && sibling(-1, node, parentNode)?.type === 'inlineMath'
          ? '$'
          : text.slice(0, dollar)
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
