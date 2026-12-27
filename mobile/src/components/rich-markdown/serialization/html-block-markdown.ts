import {
  HTML_BLOCK_OPEN,
  indentationWidth,
  isBlockStart,
  isThematicBreak,
  leadingIndentWidth,
  markerContentColumn,
  parseListLine,
  trimQuoteText,
  type ParsedListItem
} from './markdown-list-parse'
import { headingMarkdown } from './markdown-headings'
import { codeBlockMarkdown } from './html-code-block-markdown'
import { alignedSeparator, escapeTableCell } from './markdown-table-rows'
import { inlineChildren, inlineNodesMarkdown, trailingLineBreaks } from './html-inline-markdown'
import { BLOCK_WRAPPER, listMarkdown } from './html-list-markdown'
import { LIST_RUN_ATTRIBUTE, SOURCE_BREAK_ATTRIBUTE } from './markdown-inline-render'
import { isWrapBreak } from './html-emphasis-delimiter'
import { escapeParagraphLines } from './markdown-paragraph-escape'
import type { BlockMarkdownCache } from './block-markdown-cache'

const BLOCK = /^(h[1-6]|blockquote|pre|ul|ol|table|hr)$/i

const startsBlock = (text: string, inParagraph = false) =>
  isBlockStart(text, inParagraph) || HTML_BLOCK_OPEN.test(text)

// A quote kept as text may hold a list. An indent within 4 columns of the open item's text continues it and is no code.
function listIndentReader(): (above: string, indent: string) => boolean {
  const columns: number[] = []
  let afterEntity = false
  const innermost = () => columns.at(-1) ?? 0
  const closeItems = (width: number) => {
    while (innermost() > width) {
      columns.pop()
    }
  }
  return (above, indent) => {
    let inParagraph = false
    for (const line of above.split(/\r\n?|\n/)) {
      const text = line.trimStart()
      const width = leadingIndentWidth(line)
      const starts: boolean = !afterEntity && startsBlock(text, inParagraph && innermost() <= width)
      afterEntity = false
      // A wrapped line may sit left of its item's text without ending it.
      if (text && (starts || !inParagraph)) {
        closeItems(width)
      }
      const item: ParsedListItem | null =
        starts && !isThematicBreak(text) && width < innermost() + 4 ? parseListLine(text) : null
      const column = item && markerContentColumn(line)
      if (column) {
        columns.push(column)
      }
      inParagraph = item ? !startsBlock(item.text) : Boolean(text) && !starts
    }
    const width = indentationWidth(indent)
    const listOpen = columns.length > 0
    closeItems(width)
    if (listOpen && width < innermost() + 4) {
      return true
    }
    // The spelled-out indent makes its line a paragraph outside every item.
    columns.length = 0
    afterEntity = true
    return false
  }
}

// A line after a typed blank line opens a paragraph on reload, so its indent is spelled as an entity or it reads as code.
function paragraphMarkdown(nodes: Iterable<Node>, escapeBlockStarts = true): string {
  const indentOffsets: number[] = []
  let shift = 0
  let read = 0
  const continuesItem = escapeBlockStarts ? null : listIndentReader()
  const markdown = inlineNodesMarkdown(nodes)
  const text = (escapeBlockStarts ? markdown.trim() : trimQuoteText(markdown))
    .replace(/(\r\n|\r(?!\n)|\n)[ \t]+(?=\r|\n)/g, '$1')
    .replace(
      /((?:\r\n|\r(?!\n)|\n)[^\S\r\n]*(?:\r\n|\r(?!\n)|\n))([ \t]+)(?=[^\r\n]*\S)/g,
      (match, gap: string, indent: string, offset: number, source: string) => {
        const above = source.slice(read, offset)
        read = offset + gap.length
        if (continuesItem?.(above, indent)) {
          return match
        }
        const entity = indent[0] === '\t' ? '&#9;' : '&#32;'
        indentOffsets.push(offset + shift + gap.length)
        shift += entity.length - 1
        return `${gap}${entity}${indent.slice(1)}`
      }
    )
  return escapeParagraphLines(text, escapeBlockStarts, indentOffsets)
}

// A paste may nest a list under several spans. Index each wrapper once instead of rescanning its subtree.
function listWrappers(element: Element): Set<Element> {
  const wrappers = new Set<Element>()
  for (const list of element.querySelectorAll('ul, ol')) {
    let parent = list.parentElement
    while (
      parent &&
      parent !== element &&
      !wrappers.has(parent) &&
      parent.tagName.toLowerCase() !== 'li'
    ) {
      wrappers.add(parent)
      parent = parent.parentElement
    }
  }
  return wrappers
}

// Ending a list can leave bare inline siblings followed by a div around the rest of the document.
function* blockNodes(element: Element): Generator<Node | null> {
  let lists: Set<Element> | undefined
  const pending: (Node | null)[] = []
  const pushChildren = (parent: Node) => {
    for (let index = parent.childNodes.length - 1; index >= 0; index -= 1) {
      const child = parent.childNodes.item(index)
      if (child) {
        pending.push(child)
      }
    }
  }
  pushChildren(element)
  while (pending.length) {
    const node = pending.pop() ?? null
    if (node instanceof Element && BLOCK_WRAPPER.test(node.tagName)) {
      yield null
      pending.push(null)
      pushChildren(node)
    } else if (
      node instanceof Element &&
      (!BLOCK.test(node.tagName) ||
        // The toolbar can also put a list directly in a code block. Keep that fence.
        (node.localName === 'pre' &&
          node.parentElement &&
          node.parentElement !== element &&
          !BLOCK_WRAPPER.test(node.parentElement.tagName) &&
          !node.hasAttribute('data-language'))) &&
      (/^(span|label)$/i.test(node.tagName) ||
        (node.childElementCount > 0 && (lists ??= listWrappers(element)).has(node)))
    ) {
      pushChildren(node)
    } else {
      yield node
    }
  }
}

function hasBlockChild(element: Element): boolean {
  return Array.from(element.children).some(
    (child) => BLOCK.test(child.tagName) || BLOCK_WRAPPER.test(child.tagName)
  )
}

// Keep a source list tight only across adjacent runs from the same list.
function tightGap(node: Element | null, previous: Element | null): boolean {
  if (!previous || !node) {
    return false
  }
  if (previous.hasAttribute('data-setext-tight') && !hasBlockChild(previous)) {
    return previous.nextElementSibling?.contains(node) ?? false
  }
  const run = node.getAttribute(LIST_RUN_ATTRIBUTE)
  return (
    !!run &&
    node.previousElementSibling === previous &&
    run === previous.getAttribute(LIST_RUN_ATTRIBUTE)
  )
}

export function blocksMarkdown(
  element: Element,
  context: 'document' | 'quote',
  legacyChildIndent = false,
  metadata?: Element | null,
  cache?: BlockMarkdownCache
): string {
  const blocks: string[] = []
  let previous: Element | null = null
  const push = (markdown: string, source: Element | null) => {
    if (!markdown.trim()) {
      return
    }
    if (blocks.length) {
      blocks.push(tightGap(source, previous) ? '\n' : '\n\n')
    }
    blocks.push(markdown)
    previous = source
  }
  let inline: Node[] = []
  const flushInline = () => {
    if (inline.length) {
      const nodes = inline
      const parent = nodes[0]!.parentElement
      const write = () => paragraphMarkdown(nodes, context !== 'quote')
      const wholeParagraph =
        cache &&
        parent?.localName === 'p' &&
        parent.childNodes.length === nodes.length &&
        nodes.every((node) => node.parentNode === parent)
      push(wholeParagraph ? cache.markdownOf(parent, write) : write(), parent)
      inline = []
    }
  }
  for (const child of blockNodes(element)) {
    if (!child) {
      flushInline()
      continue
    }
    if (child instanceof Element) {
      const tag = child.tagName.toLowerCase()
      if (child === metadata) {
        flushInline()
        continue
      }
      const loose = context === 'document' && child.parentElement === element
      if (
        loose &&
        tag === 'br' &&
        !isWrapBreak(child) &&
        !child.hasAttribute(SOURCE_BREAK_ATTRIBUTE)
      ) {
        flushInline()
        continue
      }
      if (BLOCK.test(tag)) {
        flushInline()
        const write = () => blockMarkdown(child, legacyChildIndent)
        push(cache ? cache.markdownOf(child, write) : write(), child)
        continue
      }
    }
    inline.push(child)
  }
  flushInline()
  return blocks.join('')
}

function quoteMarkdown(element: Element, legacyChildIndent: boolean): string {
  return blocksMarkdown(element, 'quote', legacyChildIndent)
    .split('\n')
    .map((line) => (line ? `> ${line}` : '>'))
    .join('\n')
}

function headingBlocksMarkdown(element: Element): string {
  const prefix = '#'.repeat(Number(element.tagName.slice(1)))
  const blocks: string[] = []
  let inline: Node[] = []
  const flushInline = () => {
    const markdown = inlineNodesMarkdown(inline).trim()
    if (markdown) {
      blocks.push(`${prefix} ${markdown}`)
    }
    inline = []
  }
  for (const child of blockNodes(element)) {
    if (!child) {
      flushInline()
    } else if (child instanceof Element && BLOCK.test(child.tagName)) {
      flushInline()
      blocks.push(blockMarkdown(child))
    } else {
      inline.push(child)
    }
  }
  flushInline()
  return blocks.join('\n\n')
}

// A lone trailing <br> is the browser's caret placeholder (a cleared cell keeps one); a run of two is authored spacing.
function tableCellMarkdown(cell: Element): string {
  const markdown = inlineChildren(cell, 'cell')
    .replace(/\r\n?|\n/g, ' ')
    .trim()
  const trailing = trailingLineBreaks(markdown)
  return trailing.count === 1 ? markdown.slice(0, trailing.start).trimEnd() : markdown
}

export function blockMarkdown(node: Element, legacyChildIndent = false): string {
  const tag = node.tagName.toLowerCase()
  if (/^h[1-6]$/.test(tag)) {
    if (hasBlockChild(node)) {
      return headingBlocksMarkdown(node)
    }
    return headingMarkdown(node, inlineChildren(node))
  }
  if (tag === 'blockquote') {
    return quoteMarkdown(node, legacyChildIndent)
  }
  if (tag === 'pre') {
    return codeBlockMarkdown(node)
  }
  if (tag === 'ul' || tag === 'ol') {
    return listMarkdown(node, blockMarkdown, '', legacyChildIndent)
  }
  if (node instanceof HTMLTableElement) {
    const caption = node.caption ? paragraphMarkdown(node.caption.childNodes) : ''
    const rows = Array.from(node.rows)
    if (rows.length === 0) {
      return caption
    }
    const cellsFor = (row: Element) =>
      Array.from(row.children).map((cell) => escapeTableCell(tableCellMarkdown(cell)))
    const headers = cellsFor(rows[0]!)
    const bodyRows = rows.slice(1).map(cellsFor)
    const separator = Array.from(rows[0]!.children, (cell) =>
      alignedSeparator(cell.getAttribute('align'))
    ).join(' | ')
    const body = bodyRows.length
      ? `\n${bodyRows.map((row) => `| ${row.join(' | ')} |`).join('\n')}`
      : ''
    const table = `| ${headers.join(' | ')} |\n| ${separator} |${body}`
    return caption ? `${caption}\n\n${table}` : table
  }
  if (tag === 'hr') {
    const rule = node.getAttribute('data-rule') ?? ''
    return isThematicBreak(rule) ? rule : '---'
  }
  return paragraphMarkdown(node.childNodes)
}
