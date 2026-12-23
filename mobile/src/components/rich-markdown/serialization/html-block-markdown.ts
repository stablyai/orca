import { isThematicBreak } from './markdown-list-parse'
import { headingMarkdown } from './markdown-headings'
import { codeBlockMarkdown } from './html-code-block-markdown'
import { alignedSeparator, escapeTableCell } from './markdown-table-rows'
import { inlineChildren, inlineNodesMarkdown, trailingLineBreaks } from './html-inline-markdown'
import { listMarkdown } from './html-list-markdown'
import { LIST_RUN_ATTRIBUTE, SOURCE_BREAK_ATTRIBUTE } from './markdown-inline-render'
import { isBareUrl, isWrapBreak } from './html-emphasis-delimiter'
import { escapeParagraphLines } from './markdown-paragraph-escape'

const BLOCK = /^(h[1-6]|blockquote|pre|ul|ol|table|hr)$/i
const WRAPPER =
  /^(p|div|section|article|header|footer|aside|address|center|form|fieldset|legend|dl|dt|dd|main|nav|li|details|summary|figure|figcaption)$/i

// A line after a typed blank line opens a paragraph on reload, so its indent is spelled as an entity or it reads as code.
function paragraphMarkdown(nodes: Iterable<Node>, escapeBlockStarts = true): string {
  const indentOffsets: number[] = []
  let shift = 0
  const text = inlineNodesMarkdown(nodes)
    .trim()
    .replace(/(\r\n|\r(?!\n)|\n)[ \t]+(?=\r|\n)/g, '$1')
    .replace(
      /((?:\r\n|\r(?!\n)|\n)[^\S\r\n]*(?:\r\n|\r(?!\n)|\n))([ \t])(?=[^\r\n]*\S)/g,
      (_, gap: string, indent: string, offset: number) => {
        const entity = indent === '\t' ? '&#9;' : '&#32;'
        indentOffsets.push(offset + shift + gap.length)
        shift += entity.length - 1
        return `${gap}${entity}`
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
      !BLOCK.test(parent.tagName) &&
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
    if (node instanceof Element && WRAPPER.test(node.tagName)) {
      yield null
      pending.push(null)
      pushChildren(node)
    } else if (
      node instanceof Element &&
      !BLOCK.test(node.tagName) &&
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
    (child) => BLOCK.test(child.tagName) || WRAPPER.test(child.tagName)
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

// Joining a bare URL to the next inline element makes the reader swallow its Markdown as URL text.
function endsInUrl(nodes: Node[]): boolean {
  for (let i = nodes.length - 1; i >= 0; i--) {
    const node = nodes[i]!
    if (node instanceof Element) {
      return isBareUrl(node)
    }
    const text = node.nodeValue ?? ''
    const start = Math.max(text.lastIndexOf('https://'), text.lastIndexOf('http://'))
    if (/[\s<>]/.test(text.slice(Math.max(start, 0)))) {
      return false
    }
    if (start >= 0) {
      return true
    }
  }
  return false
}

export function blocksMarkdown(
  element: Element,
  context: 'document' | 'quote',
  legacyChildIndent = false,
  metadata?: Element | null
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
      push(paragraphMarkdown(inline, context !== 'quote'), inline[0]!.parentElement)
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
      if ((tag === 'img' || tag === 'a' || tag === 'code') && endsInUrl(inline)) {
        flushInline()
      }
      if (BLOCK.test(tag)) {
        flushInline()
        push(blockMarkdown(child, legacyChildIndent), child)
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
    const rows = Array.from(node.rows)
    if (rows.length === 0) {
      return ''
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
    return `| ${headers.join(' | ')} |\n| ${separator} |${body}`
  }
  if (tag === 'hr') {
    const rule = node.getAttribute('data-rule') ?? ''
    return isThematicBreak(rule) ? rule : '---'
  }
  return paragraphMarkdown(node.childNodes)
}
