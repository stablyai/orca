import type { MarkdownTokenizer, MarkdownToken, MarkdownLexerConfiguration } from '@tiptap/core'
import { OrderedList, ORDERED_LIST_MARKER_PATTERN } from '@tiptap/extension-list'

// Same as the base tokenizer's paragraph-interrupter patterns, which it does not export.
const paragraphInterrupters = [
  /^#{1,6}(?:\s|$)/,
  /^[-+*]\s+/,
  /^(?:```|~~~)/,
  /^\$\$/,
  /^(?:(?:-[ \t]*){3,}|(?:_[ \t]*){3,}|(?:\*[ \t]*){3,})$/
]

const orderedListMarker = new RegExp(`^\\s*(?:${ORDERED_LIST_MARKER_PATTERN})[.)]`)
const orderedListStart = new RegExp(`^\\s*(?:${ORDERED_LIST_MARKER_PATTERN})[.)]\\s`)
const lineTerminator = /[\n\r\u2028\u2029]/

/** Linear form of the base's item pattern `^(\s*)(marker)([.)])\s+(.*)$` (no m flag), which
 *  backtracks quadratically on long whitespace: `\s+` may cross line terminators, `.*` may not. */
function isOrderedListItem(line: string): boolean {
  const marker = orderedListMarker.exec(line)
  if (!marker) {
    return false
  }
  const rest = line.slice(marker[0].length)
  const content = rest.trimStart()
  return content.length < rest.length && !lineTerminator.test(content)
}

// Tiptap always treats the marker line as prose. Let Marked parse the block below it.
const separateMarker =
  /^( {0,3})\d{1,9}[.)] \n[ \t]+(?:```|~~~|#{1,6}(?:[ \t]|$)|>|[-+*][ \t]|\*\*\*$|\d{1,9}\. )/m
// Tiptap trims only the first line of a leading nested fence, leaving spaces in its body.
const nestedFence =
  /^( {0,3}\d{1,9}[.)] )(?![ \t]|```|~~~)[^\n]+\n( +)(?:[-+*] |\d{1,9}[.)] \n +)(?:```|~~~)/m
const baseParser = OrderedList.config.parseMarkdown
const baseTokenizer = OrderedList.config.markdownTokenizer as MarkdownTokenizer

/** The base tokenizer splits all remaining source into lines for every list, which is quadratic in
 *  large files. It always stops at an unindented, non-item line that interrupts a paragraph or comes
 *  after a blank line in the same item, so cut there. */
function boundOrderedListSource(src: string): string {
  let lineStart = src.indexOf('\n') + 1
  // Like the base, per item: a blank line anywhere in the item ends lazy continuation.
  let sawBlankLine = false
  while (lineStart > 0 && lineStart < src.length) {
    const lineEnd = src.indexOf('\n', lineStart)
    const line = src.slice(lineStart, lineEnd === -1 ? undefined : lineEnd)
    if (isOrderedListItem(line)) {
      sawBlankLine = false
    } else if (line.trim() === '') {
      sawBlankLine = true
    } else if (
      !/^\s/.test(line) &&
      (sawBlankLine || paragraphInterrupters.some((pattern) => pattern.test(line)))
    ) {
      // Exclude the newline too: a trailing empty line would join the list's raw source.
      return src.slice(0, lineStart - 1)
    }
    if (lineEnd === -1) {
      break
    }
    lineStart = lineEnd + 1
  }
  return src
}

function needsBlockParser(source: string): boolean {
  const marker = separateMarker.exec(source)
  return (
    /^ {0,3}\d{1,9}[.)][ \t]/.test(source) &&
    ((marker !== null && source.startsWith(marker[1])) || nestedFence.test(source))
  )
}

// Parse only the block-leading item with Marked. It strips numbered checkbox labels and
// starts a new list when a sibling uses a different delimiter.
function tokenizeSiblings(
  source: string,
  tokens: MarkdownToken[],
  lexer: MarkdownLexerConfiguration
): MarkdownToken | undefined {
  const first = /^( {0,3})(\d+)/.exec(source)
  if (!first) {
    return undefined
  }
  const siblings = source.split(new RegExp(`\\n(?=${first[1]}\\d+[.)][ \\t])`))
  if (siblings.length < 2 && nestedFence.exec(source)?.index !== 0) {
    return undefined
  }
  const items: MarkdownToken[] = []
  for (const sibling of siblings) {
    const fence = nestedFence.exec(sibling)
    if (fence?.index === 0) {
      // Keep the parent line as prose. The block parser would discard a leading [x] as a checkbox.
      const [head, ...lines] = sibling.split('\n')
      const parent = baseTokenizer.tokenize(head, tokens, lexer)?.items?.[0]
      const indent = Math.min(fence[1].length, fence[2].length)
      if (!parent?.tokens) {
        return undefined
      }
      const nested = lexer.blockTokens(
        lines
          .map((line) => line.slice(Math.min(indent, line.length - line.trimStart().length)))
          .join('\n')
      )
      items.push({ ...parent, raw: sibling, tokens: [...parent.tokens, ...nested] })
      continue
    }
    const list = needsBlockParser(sibling)
      ? lexer.blockTokens(sibling)[0]
      : baseTokenizer.tokenize(sibling, tokens, lexer)
    if (!list?.ordered || !list.items?.length || list.raw?.trimEnd() !== sibling.trimEnd()) {
      return undefined
    }
    items.push(...list.items)
  }
  return { type: 'list', raw: source, ordered: true, start: Number(first[2]), items }
}

export const RichMarkdownOrderedList = OrderedList.extend({
  addAttributes() {
    // Why: Markdown reads only numeric markers, so a lettered HTML paste shows and saves as "1."
    const { type: _letteredType, ...attributes } = this.parent?.() ?? {}
    return attributes
  },
  parseMarkdown(token, helpers) {
    if (token.ordered && token.items?.some((item) => item.raw && separateMarker.test(item.raw))) {
      const content = helpers.parseChildren(
        token.items.map((item) =>
          item.tokens?.[0]?.type === 'space' && item.raw && separateMarker.test(item.raw)
            ? { ...item, tokens: item.tokens.slice(1) }
            : item
        )
      )
      return { type: 'orderedList', attrs: { start: token.start ?? 1 }, content }
    }
    return baseParser?.(token, helpers) ?? []
  },
  markdownTokenizer: {
    ...baseTokenizer,
    tokenize(src, tokens, lexer) {
      // Why: the base tokenizer scans the full remaining source before rejecting a non-list, and
      // accepts exactly when its first line is an item. Check the marker first: most calls are prose.
      if (!orderedListStart.test(src)) {
        return undefined
      }
      const firstLineEnd = src.indexOf('\n')
      if (!isOrderedListItem(firstLineEnd === -1 ? src : src.slice(0, firstLineEnd))) {
        return undefined
      }
      const source = boundOrderedListSource(src)
      if (needsBlockParser(source)) {
        return tokenizeSiblings(source, tokens, lexer)
      }
      return baseTokenizer.tokenize(source, tokens, lexer)
    }
  }
})
