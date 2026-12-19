import { codeBlockMarkdown } from './html-code-block-markdown'
import { alignedSeparator, escapeTableCell } from './markdown-table-rows'
import {
  inlineChildren,
  inlineMarkdown,
  inlineNodesMarkdown,
  trailingLineBreaks
} from './html-inline-markdown'
import { holdsUnownedList, listMarkdown } from './html-list-markdown'
import {
  escapeParagraphLinesWithOffsets,
  hasQuoteLiteralTrigger,
  protectQuoteRun,
  unshieldedFenceEntityOffsets
} from './markdown-paragraph-escape'

// A line after a typed blank line opens a paragraph on reload, so its indent is spelled as an entity or it reads as code.
function paragraphMarkdownWithOffsets(
  nodes: Iterable<Node>,
  escapeBlockStarts = true
): [string, number[]] {
  return escapeParagraphLinesWithOffsets(
    inlineNodesMarkdown(nodes)
      .trim()
      .replace(/\n[ \t]+(?=\n)/g, '\n')
      .replace(/(\n\n)([ \t])/g, (_, gap: string, indent: string) =>
        indent === '\t' ? `${gap}&#9;` : `${gap}&#32;`
      ),
    escapeBlockStarts
  )
}

function paragraphMarkdown(nodes: Iterable<Node>, escapeBlockStarts = true): string {
  return paragraphMarkdownWithOffsets(nodes, escapeBlockStarts)[0]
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
  escapeBlockStarts = true,
  onBlock?: (markdown: string, isCode: boolean, isParagraph: boolean) => void
): string {
  const blocks: string[] = []
  const emit = (markdown: string, isCode: boolean, isParagraph: boolean) => {
    if (!markdown) {
      return
    }
    if (onBlock) {
      onBlock(markdown, isCode, isParagraph)
    } else {
      blocks.push(markdown)
    }
  }
  let inline: Node[] = []
  const flushInline = () => {
    emit(paragraphMarkdown(inline, escapeBlockStarts), false, true)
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
      emit(blockMarkdown(child), true, false)
      continue
    }
    if (tag === 'ul' || tag === 'ol') {
      flushInline()
      emit(listMarkdown(child), Boolean(child.querySelector('pre')), false)
      continue
    }
    if (containsLists && holdsUnownedList(child)) {
      flushInline()
      if (onBlock) {
        blocksAroundLists(child, false, escapeBlockStarts, onBlock)
      } else {
        emit(blocksAroundLists(child, false, escapeBlockStarts), false, false)
      }
      continue
    }
    inline.push(child)
  }
  flushInline()
  return blocks.join('\n\n')
}

function quoteMarkdown(element: Element, legacyChildIndent: boolean): string {
  const blocks: string[] = []
  let run: [string, number[]][] = []
  let runMayFallback = false
  let inline: Node[] = []
  const flushRun = () => {
    if (run.length > 0) {
      blocks.push(...(runMayFallback ? protectQuoteRun(run) : run.map(([text]) => text)))
      run = []
      runMayFallback = false
    }
  }
  const flushInline = () => {
    const [markdown, offsets] = paragraphMarkdownWithOffsets(inline, false)
    if (markdown) {
      run.push([markdown, offsets])
      runMayFallback ||= hasQuoteLiteralTrigger(markdown)
    }
    inline = []
  }
  for (const child of element.childNodes) {
    if (
      child instanceof Element &&
      /^(p|div|h[1-6]|blockquote|pre|ul|ol|table|hr)$/.test(child.tagName.toLowerCase())
    ) {
      flushInline()
      const tag = child.tagName.toLowerCase()
      const preserveCode =
        (tag === 'p' || tag === 'div') &&
        Boolean(child.querySelector('pre')) &&
        hasParagraphCodeBlock(child)
      if (preserveCode || ((tag === 'p' || tag === 'div') && holdsUnownedList(child))) {
        blocksAroundLists(child, preserveCode, false, (md, isCode, isParagraph) => {
          if (isCode) {
            flushRun()
            blocks.push(md)
          } else {
            run.push([md, unshieldedFenceEntityOffsets(md)])
            if (isParagraph) {
              runMayFallback ||= hasQuoteLiteralTrigger(md)
            }
          }
        })
      } else if (tag === 'pre' || child.querySelector('pre')) {
        flushRun()
        const markdown = blockMarkdown(child, legacyChildIndent, false)
        if (markdown.trim()) {
          blocks.push(markdown)
        }
      } else if (tag === 'p' || tag === 'div') {
        const entry = paragraphMarkdownWithOffsets(child.childNodes, false)
        if (entry[0].trim()) {
          run.push(entry)
          runMayFallback ||= hasQuoteLiteralTrigger(entry[0])
        }
      } else {
        const md = blockMarkdown(child, legacyChildIndent, false)
        if (md.trim()) {
          run.push([md, unshieldedFenceEntityOffsets(md)])
        }
      }
    } else {
      inline.push(child)
    }
  }
  flushInline()
  flushRun()
  return blocks
    .join('\n\n')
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
    return `${'#'.repeat(Number(tag.slice(1)))} ${inlineChildren(node).trim()}`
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
    return listMarkdown(node, '', legacyChildIndent)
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
    return '---'
  }
  if (tag === 'img') {
    return inlineMarkdown(node)
  }
  return paragraphMarkdown(node.childNodes, escapeBlockStarts)
}
