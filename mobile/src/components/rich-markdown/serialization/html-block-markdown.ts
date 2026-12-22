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

const BLOCKS = 'h1,h2,h3,h4,h5,h6,blockquote,pre,ul,ol,table,hr'
const WRAPPERS =
  'p,div,address,article,aside,dd,details,dl,dt,figcaption,figure,footer,header,li,main,nav,section,summary'
const NESTED_BLOCKS = `${WRAPPERS},${BLOCKS}`
const MARKS = 'a,b,code,del,em,i,s,strike,strong'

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

// Opening a mark or link drops its formatting or address, so only a list inside is worth that.
function isWrapper(element: Element): boolean {
  if (element.matches(BLOCKS)) {
    return false
  }
  return element.matches(MARKS)
    ? holdsUnownedList(element)
    : element.matches(WRAPPERS) || element.querySelector(NESTED_BLOCKS) !== null
}

/** An element's nodes with every wrapper opened, and null where one starts or ends. */
function* unwrappedNodes(element: Element): Generator<Node | null> {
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
    if (node instanceof Element && isWrapper(node)) {
      yield null
      pending.push(null)
      pushChildren(node)
    } else {
      yield node
    }
  }
}

// Buttons and pastes nest blocks in a p or div; written inline, their words would run together.
function nestedBlocksMarkdown(
  element: Element,
  legacyChildIndent: boolean,
  escapeBlockStarts: boolean
): string {
  const blocks: string[] = []
  let gap = ''
  const push = (markdown: string, tight = false) => {
    if (markdown.trim()) {
      blocks.push(gap, markdown)
      gap = tight ? '\n' : '\n\n'
    }
  }
  let inline: Node[] = []
  const flushInline = () => {
    push(paragraphMarkdown(inline, escapeBlockStarts))
    inline = []
  }
  for (const child of unwrappedNodes(element)) {
    if (child === null) {
      flushInline()
    } else if (child instanceof Element && child.matches(BLOCKS)) {
      flushInline()
      push(blockMarkdown(child, legacyChildIndent), child.hasAttribute('data-setext-tight'))
    } else {
      inline.push(child)
    }
  }
  flushInline()
  return blocks.join('')
}

function quoteMarkdown(element: Element, legacyChildIndent: boolean): string {
  return nestedBlocksMarkdown(element, legacyChildIndent, false)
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
  for (const child of Array.from(element.childNodes)) {
    if (child instanceof Element && child.matches(BLOCKS)) {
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
    if (Array.from(node.children).some((child) => child.matches(BLOCKS))) {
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
  return node.querySelector(NESTED_BLOCKS)
    ? nestedBlocksMarkdown(node, legacyChildIndent, escapeBlockStarts)
    : paragraphMarkdown(node.childNodes, escapeBlockStarts)
}
