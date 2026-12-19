import type { MarkdownLexerConfiguration, MarkdownToken, MarkdownTokenizer } from '@tiptap/core'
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

const baseTokenizer = OrderedList.config.markdownTokenizer as MarkdownTokenizer
const baseParseMarkdown = OrderedList.config.parseMarkdown

// GFM task marker at the start of an item: `[ ]`, `[x]` or `[X]`, then whitespace.
const taskMarker = /^\[([ xX])\][ \t]+/

/** Mark `1. [ ] text` items as tasks and drop the marker from their text, as GFM does. */
function markOrderedTaskItems(token: MarkdownToken, lexer: MarkdownLexerConfiguration): void {
  if (token.type !== 'list' || !token.ordered) {
    return
  }
  for (const item of token.items ?? []) {
    const first = item.tokens?.[0]
    const text =
      first?.type === 'paragraph' || first?.type === 'text' ? (first.text ?? first.raw) : undefined
    const marker = typeof text === 'string' ? taskMarker.exec(text) : null
    if (first && typeof text === 'string' && marker) {
      // Continuation indent is not part of the text; Tiptap leaves part of it on each line.
      const rest = text.slice(marker[0].length).replace(/\n[ \t]+/g, '\n')
      first.text = rest
      first.raw = rest
      first.tokens = lexer.inlineTokens(rest)
      item.task = true
      item.checked = marker[1] !== ' '
    }
    for (const child of item.tokens ?? []) {
      markOrderedTaskItems(child, lexer)
    }
  }
}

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

export const RichMarkdownOrderedList = OrderedList.extend({
  // Why: GFM lets an ordered list item be a task (`1. [ ] text`), and Preview shows it as one.
  content: '(listItem | taskItem)+',
  parseMarkdown(token, helpers) {
    const parsed = baseParseMarkdown?.(token, helpers) ?? []
    if (Array.isArray(parsed) || !Array.isArray(parsed.content) || !token.items) {
      return parsed
    }
    return {
      ...parsed,
      content: parsed.content.map((child, index) => {
        const item = token.items?.[index]
        if (!item?.task || child.type !== 'listItem') {
          return child
        }
        return {
          type: 'taskItem',
          attrs: { checked: Boolean(item.checked) },
          content: child.content?.length ? child.content : [{ type: 'paragraph', content: [] }]
        }
      })
    }
  },
  addAttributes() {
    // Why: Markdown reads only numeric markers, so a lettered HTML paste shows and saves as "1."
    const { type: _letteredType, ...attributes } = this.parent?.() ?? {}
    return attributes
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
      const token = baseTokenizer.tokenize(boundOrderedListSource(src), tokens, lexer)
      if (token) {
        markOrderedTaskItems(token, lexer)
      }
      return token
    }
  }
})
