import { memoizeSuccessfulLoad } from '#shared/concurrency/memoize-successful-load'
import { jiraInlineCode, remarkJiraTableCode } from '#shared/jira/jira-table-code'
import { escapeTablePipes } from './adf-markdown-table'

type AdfNode = Record<string, unknown>
type AdfMark = { type: string; attrs?: Record<string, unknown> }

// Structural subset of the mdast nodes remark-parse + remark-gfm produce.
type MdNode = {
  type: string
  value?: string
  children?: MdNode[]
  depth?: number
  ordered?: boolean | null
  start?: number | null
  checked?: boolean | null
  lang?: string | null
  url?: string
  alt?: string | null
  identifier?: string
  label?: string | null
  position?: { start: { offset?: number; column?: number }; end: { offset?: number } }
}

type MarkdownParser = (markdown: string) => MdNode
type ConversionContext = {
  definitions: Map<string, MdNode>
  source: string
  linkedDefinitions: Set<MdNode>
  retainedDefinitions: Set<string>
}

// ADF only allows these block types inside list items and blockquotes.
const CONTAINER_BLOCKS = new Set(['paragraph', 'list', 'code'])

// Load the grammar only when a Cloud submission needs an ADF document.
const loadMarkdownParser = memoizeSuccessfulLoad((): Promise<MarkdownParser> =>
  Promise.all([
    import('unified'),
    import('remark-parse'),
    import('#shared/comment-markdown-parse-plugins')
  ]).then(([{ unified }, { default: remarkParse }, { commentMarkdownParsePlugins }]) => {
    const processor = unified()
      .use(remarkParse)
      .use(commentMarkdownParsePlugins)
      .use(remarkJiraTableCode)
    return (markdown: string): MdNode => processor.runSync(processor.parse(markdown), markdown)
  })
)

function sourceText(node: MdNode, context: ConversionContext): string {
  const start = node.position?.start.offset
  const end = node.position?.end.offset
  let cursor = start
  let text = ''
  const retain = (part: MdNode, inTable = false): void => {
    if ((part.type === 'linkReference' || part.type === 'imageReference') && part.identifier) {
      context.retainedDefinitions.add(part.identifier)
    }
    // A nested table is saved as Markdown text. Restore its code spans in place of Jira tags.
    if (part.type === 'inlineCode' && part.value !== undefined) {
      const from = part.position?.start.offset
      const to = part.position?.end.offset
      if (from !== undefined && to !== undefined && context.source[from] === '<') {
        text += context.source.slice(cursor, from)
        text += inTable
          ? escapeTablePipes(jiraInlineCode(part.value.replaceAll('|', '\\|')))
          : jiraInlineCode(part.value)
        cursor = to
      }
    }
    part.children?.forEach((child) => retain(child, inTable || part.type === 'table'))
  }
  retain(node)
  if (start === undefined || end === undefined) {
    return node.value ?? ''
  }
  const indent = (node.position?.start.column ?? 1) - 1
  return (text + context.source.slice(cursor, end))
    .split('\n')
    .map((line, index) =>
      index > 0 && /^[ >]*$/.test(line.slice(0, indent)) ? line.slice(indent) : line
    )
    .join('\n')
}

/** A rendered link already shows it; any other definition is text the user typed. */
function isShownAsLink(node: MdNode, context: ConversionContext): boolean {
  return (
    context.linkedDefinitions.has(node) && !context.retainedDefinitions.has(node.identifier ?? '')
  )
}

function collectDefinitions(node: MdNode, definitions: Map<string, MdNode>): void {
  if (
    node.type === 'definition' &&
    node.identifier &&
    node.url &&
    !definitions.has(node.identifier)
  ) {
    definitions.set(node.identifier, node)
  }
  for (const child of node.children ?? []) {
    collectDefinitions(child, definitions)
  }
}

// Script-capable or relative destinations keep their label as plain text.
const SAFE_LINK_PATTERN = /^(?:https?:\/\/|mailto:)/i

/** Where a link or image may lead, from its own address or its definition; null when it must stay text. */
function safeDestination(node: MdNode, context: ConversionContext): string | null {
  const definition =
    node.url === undefined ? context.definitions.get(node.identifier ?? '') : undefined
  const url = node.url ?? definition?.url
  if (!url || !SAFE_LINK_PATTERN.test(url)) {
    return null
  }
  if (definition) {
    context.linkedDefinitions.add(definition)
  }
  return url
}

function withMark(marks: AdfMark[], mark: AdfMark): AdfMark[] {
  return marks.some((existing) => existing.type === mark.type) ? marks : [...marks, mark]
}

function withLink(marks: AdfMark[], url: string): AdfMark[] {
  return withMark(marks, { type: 'link', attrs: { href: url } })
}

function textNodes(text: string, marks: AdfMark[]): AdfNode[] {
  const nodes: AdfNode[] = []
  // Why: Orca renders Jira bodies with remark-breaks, so a single newline is a
  // visible line break there; send it as hardBreak instead of a new paragraph.
  text.split('\n').forEach((line, index) => {
    if (index > 0) {
      nodes.push({ type: 'hardBreak' })
    }
    if (line) {
      nodes.push(
        marks.length > 0 ? { type: 'text', text: line, marks } : { type: 'text', text: line }
      )
    }
  })
  return nodes
}

/** Markdown that Jira has no form for, shown as it was typed. */
function typedText(node: MdNode, context: ConversionContext, marks: AdfMark[] = []): AdfNode[] {
  return textNodes(sourceText(node, context), marks)
}

function inlineNodes(
  nodes: MdNode[] | undefined,
  marks: AdfMark[],
  context: ConversionContext
): AdfNode[] {
  return (nodes ?? []).flatMap((node) => inlineNode(node, marks, context))
}

function linkNodes(
  node: MdNode,
  url: string,
  marks: AdfMark[],
  context: ConversionContext
): AdfNode[] {
  const linkedMarks = withLink(marks, url)
  const label = inlineNodes(node.children, linkedMarks, context)
  // An empty label would otherwise drop the destination.
  return label.length > 0 ? label : textNodes(url, linkedMarks)
}

function inlineNode(node: MdNode, marks: AdfMark[], context: ConversionContext): AdfNode[] {
  switch (node.type) {
    case 'text':
      return textNodes(node.value ?? '', marks)
    case 'html':
      return /^<br\s*\/?>$/i.test(node.value ?? '')
        ? [{ type: 'hardBreak' }]
        : typedText(node, context, marks)
    case 'inlineCode':
      // ADF lets `code` combine only with `link`.
      return textNodes((node.value ?? '').replace(/\n/g, ' '), [
        ...marks.filter((mark) => mark.type === 'link'),
        { type: 'code' }
      ])
    case 'break':
      return [{ type: 'hardBreak' }]
    case 'emphasis':
      return inlineNodes(node.children, withMark(marks, { type: 'em' }), context)
    case 'strong':
      return inlineNodes(node.children, withMark(marks, { type: 'strong' }), context)
    case 'delete':
      return inlineNodes(node.children, withMark(marks, { type: 'strike' }), context)
    case 'link':
    case 'linkReference': {
      const url = safeDestination(node, context)
      return url ? linkNodes(node, url, marks, context) : typedText(node, context, marks)
    }
    case 'image':
    case 'imageReference': {
      const url = safeDestination(node, context)
      return url
        ? textNodes(node.alt || url, withLink(marks, url))
        : typedText(node, context, marks)
    }
    case 'footnoteReference':
      return typedText(node, context, marks)
    default:
      return node.children
        ? inlineNodes(node.children, marks, context)
        : textNodes(node.value ?? '', marks)
  }
}

function paragraph(content: AdfNode[]): AdfNode {
  return { type: 'paragraph', content }
}

function containerBlocks(nodes: MdNode[] | undefined, context: ConversionContext): AdfNode[] {
  const blocks = (nodes ?? []).flatMap((node) =>
    CONTAINER_BLOCKS.has(node.type)
      ? blockNode(node, context)
      : [paragraph(typedText(node, context))]
  )
  return blocks.length ? blocks : [paragraph([])]
}

function listItemNode(node: MdNode, context: ConversionContext): AdfNode {
  const content = containerBlocks(node.children, context)
  if (content[0]?.type !== 'paragraph') {
    content.unshift(paragraph([]))
  }
  if (typeof node.checked !== 'boolean') {
    return { type: 'listItem', content }
  }
  // Task-list checkboxes have no ADF list-item equivalent; keep them as text.
  const [first, ...rest] = content
  const inline = Array.isArray(first?.content) ? first.content : []
  const checkbox = { type: 'text', text: node.checked ? '[x] ' : '[ ] ' }
  return { type: 'listItem', content: [paragraph([checkbox, ...inline]), ...rest] }
}

function listNode(node: MdNode, context: ConversionContext): AdfNode {
  const items = (node.children ?? []).map((item) => listItemNode(item, context))
  if (!node.ordered) {
    return { type: 'bulletList', content: items }
  }
  const start = typeof node.start === 'number' && node.start >= 0 ? node.start : 1
  return {
    type: 'orderedList',
    ...(start === 1 ? {} : { attrs: { order: start } }),
    content: items
  }
}

function tableNode(node: MdNode, context: ConversionContext): AdfNode {
  return {
    type: 'table',
    content: (node.children ?? []).map((row, rowIndex) => ({
      type: 'tableRow',
      content: (row.children ?? []).map((cell) => ({
        type: rowIndex === 0 ? 'tableHeader' : 'tableCell',
        attrs: {},
        content: [paragraph(inlineNodes(cell.children, [], context))]
      }))
    }))
  }
}

function blockNodes(nodes: MdNode[] | undefined, context: ConversionContext): AdfNode[] {
  return (nodes ?? []).flatMap((node) => blockNode(node, context))
}

function blockNode(node: MdNode, context: ConversionContext): AdfNode[] {
  switch (node.type) {
    case 'paragraph':
      return [paragraph(inlineNodes(node.children, [], context))]
    case 'heading':
      return [
        {
          type: 'heading',
          attrs: { level: Math.min(Math.max(node.depth ?? 1, 1), 6) },
          content: inlineNodes(node.children, [], context)
        }
      ]
    case 'thematicBreak':
      return [{ type: 'rule' }]
    case 'blockquote':
      return [
        {
          type: 'blockquote',
          content: containerBlocks(node.children, context)
        }
      ]
    case 'list':
      return [listNode(node, context)]
    case 'code':
      return [
        {
          type: 'codeBlock',
          ...(node.lang ? { attrs: { language: node.lang } } : {}),
          content: node.value ? [{ type: 'text', text: node.value }] : []
        }
      ]
    case 'table':
      return [tableNode(node, context)]
    case 'definition':
    case 'html':
    case 'footnoteDefinition':
      return [paragraph(typedText(node, context))]
    default:
      return node.children
        ? blockNodes(node.children, context)
        : node.value
          ? [paragraph(textNodes(node.value, []))]
          : []
  }
}

/** Converts Markdown typed in Orca into the ADF document Jira Cloud (REST v3) stores. */
export async function markdownToAdf(input: string): Promise<AdfNode> {
  const markdown = input.replace(/\r\n?/g, '\n')
  const parse = await loadMarkdownParser()
  const root = parse(markdown)
  const context: ConversionContext = {
    definitions: new Map(),
    source: markdown,
    linkedDefinitions: new Set(),
    retainedDefinitions: new Set()
  }
  collectDefinitions(root, context.definitions)
  const blocks = (root.children ?? []).map((node) => ({ node, content: blockNode(node, context) }))
  return {
    type: 'doc',
    version: 1,
    // Links can precede or follow their definition, so this is known only now.
    content: blocks.flatMap(({ node, content }) => (isShownAsLink(node, context) ? [] : content))
  }
}
