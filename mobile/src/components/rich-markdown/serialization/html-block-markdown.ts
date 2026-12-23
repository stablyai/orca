import { isThematicBreak } from './markdown-list-parse'
import { headingMarkdown } from './markdown-headings'
import { codeBlockMarkdown } from './html-code-block-markdown'
import { alignedSeparator, escapeTableCell } from './markdown-table-rows'
import {
  inlineChildren,
  inlineMarkdown,
  inlineNodesMarkdown,
  trailingLineBreaks
} from './html-inline-markdown'
import { holdsUnownedList, listMarkdown } from './html-list-markdown'
import { escapeParagraphLines } from './markdown-paragraph-escape'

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

function* paragraphCodeNodes(element: Element): Generator<Node | null> {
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
    if (node instanceof Element && /^(p|div)$/i.test(node.tagName)) {
      yield null
      pending.push(null)
      pushChildren(node)
    } else {
      yield node
    }
  }
}

function hasParagraphCodeBlock(element: Element): boolean {
  for (const node of paragraphCodeNodes(element)) {
    if (node instanceof Element && node.tagName.toLowerCase() === 'pre') {
      return true
    }
  }
  return false
}

// WebKit 26.4/Chromium 147 insertUnorderedList nests ul inside p; serialize surrounding inline runs and list as separate blocks or typed list markers vanish. Leave DOM unchanged.
function blocksAroundLists(
  element: Element,
  preserveCode = false,
  escapeBlockStarts = true
): string {
  const blocks: string[] = []
  let inline: Node[] = []
  const flushInline = () => {
    const markdown = paragraphMarkdown(inline, escapeBlockStarts)
    if (markdown) {
      blocks.push(markdown)
    }
    inline = []
  }
  const containsLists = !preserveCode || holdsUnownedList(element)
  const nodes = preserveCode ? paragraphCodeNodes(element) : Array.from(element.childNodes)
  for (const child of nodes) {
    if (child === null) {
      flushInline()
      continue
    }
    if (!(child instanceof Element)) {
      inline.push(child)
      continue
    }
    const tag = child.tagName.toLowerCase()
    if (preserveCode && tag === 'pre') {
      flushInline()
      blocks.push(blockMarkdown(child))
      continue
    }
    if (tag === 'ul' || tag === 'ol') {
      flushInline()
      blocks.push(listMarkdown(child, blockMarkdown))
      continue
    }
    if (containsLists && holdsUnownedList(child)) {
      flushInline()
      blocks.push(blocksAroundLists(child, false, escapeBlockStarts))
      continue
    }
    inline.push(child)
  }
  flushInline()
  return blocks.filter(Boolean).join('\n\n')
}

function quoteMarkdown(element: Element, legacyChildIndent: boolean): string {
  const blocks: string[] = []
  let gap = ''
  const push = (markdown: string, tight = false) => {
    blocks.push(gap, markdown)
    gap = tight ? '\n' : '\n\n'
  }
  let inline: Node[] = []
  const flushInline = () => {
    const markdown = paragraphMarkdown(inline, false)
    if (markdown) {
      push(markdown)
    }
    inline = []
  }
  for (const child of element.childNodes) {
    if (
      child instanceof Element &&
      /^(p|div|h[1-6]|blockquote|pre|ul|ol|table|hr)$/.test(child.tagName.toLowerCase())
    ) {
      flushInline()
      const markdown = blockMarkdown(child, legacyChildIndent, false)
      if (markdown.trim()) {
        push(markdown, child.hasAttribute('data-setext-tight'))
      }
    } else {
      inline.push(child)
    }
  }
  flushInline()
  return blocks
    .join('')
    .split('\n')
    .map((line) => (line ? `> ${line}` : '>'))
    .join('\n')
}

function headingCodeMarkdown(element: Element): string {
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
  for (const child of Array.from(element.childNodes)) {
    if (child instanceof Element && child.tagName.toLowerCase() === 'pre') {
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

// Unknown block elements serialize inline content so browser-created tags cannot lose user text.
export function blockMarkdown(
  node: Node,
  legacyChildIndent = false,
  escapeBlockStarts = true
): string {
  if (node.nodeType === Node.TEXT_NODE) {
    return paragraphMarkdown([node], escapeBlockStarts)
  }
  if (!(node instanceof Element)) {
    return ''
  }
  const tag = node.tagName.toLowerCase()
  if (/^h[1-6]$/.test(tag)) {
    if (Array.from(node.children).some((child) => child.tagName.toLowerCase() === 'pre')) {
      return headingCodeMarkdown(node)
    }
    return headingMarkdown(node, inlineChildren(node))
  }
  if (tag === 'p' || tag === 'div') {
    if (node.querySelector('pre') && hasParagraphCodeBlock(node)) {
      return blocksAroundLists(node, true, escapeBlockStarts)
    }
    return holdsUnownedList(node)
      ? blocksAroundLists(node, false, escapeBlockStarts)
      : paragraphMarkdown(node.childNodes, escapeBlockStarts)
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
  if (tag === 'table') {
    const rows = Array.from(node.querySelectorAll('tr'))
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
  if (tag === 'img') {
    return inlineMarkdown(node)
  }
  return paragraphMarkdown(node.childNodes, escapeBlockStarts)
}
