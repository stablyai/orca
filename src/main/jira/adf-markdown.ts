import { renderTable } from './adf-markdown-table'
import { escapeMarkdownLinkDestination } from './adf-media-destination'
import { isAdfInlineNode } from './adf-nodes'
import { renderTaskList } from './adf-task-list'
import { renderAdfInline } from './adf-text-marks'

type JiraAdfRecord = Record<string, unknown>

type MarkdownBlock = {
  kind: 'block' | 'list'
  text: string
}

export type JiraAdfMediaAttrs = {
  id?: string
  url?: string
  alt?: string
  type?: string
  /** Set when `id` is the attachment's own id: the page that serves its file. */
  href?: string
}

/** Returns markdown for a media node (usually `![alt](src)`), or null to fall back. */
export type JiraAdfMediaResolver = (attrs: JiraAdfMediaAttrs) => string | null

export type AdfToMarkdownOptions = {
  resolveMedia?: JiraAdfMediaResolver
  /** A GFM cell holds one line, so blocks inside it drop their multi-line Markdown syntax. */
  inTable?: boolean
}

function asRecord(value: unknown): JiraAdfRecord {
  return value && typeof value === 'object' ? (value as JiraAdfRecord) : {}
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : []
}

function asString(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function positiveInteger(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : fallback
}

function headingLevel(value: unknown): number {
  return Math.min(Math.max(positiveInteger(value, 1), 1), 6)
}

export function escapeMarkdownAlt(text: string): string {
  return text.replace(/[[\]]/g, '')
}

function mediaAttrsFromRecord(record: JiraAdfRecord): JiraAdfMediaAttrs {
  const attrs = asRecord(record.attrs)
  return {
    id: asString(attrs.id) || undefined,
    url: asString(attrs.url) || undefined,
    alt: asString(attrs.alt) || asString(attrs.name) || undefined,
    type: asString(attrs.type) || undefined,
    href: asString(attrs.href) || undefined
  }
}

export function unresolvedMediaPlaceholder(attrs: JiraAdfMediaAttrs): string {
  const label = escapeMarkdownAlt(attrs.alt?.trim() || 'Image')
  // Preserve a visible marker when media cannot be downloaded.
  return `*[${label}]*`
}

/** Collect media attributes in document order without rendering. */
export function collectAdfMediaAttrs(value: unknown): JiraAdfMediaAttrs[] {
  const collected: JiraAdfMediaAttrs[] = []

  const walk = (node: unknown): void => {
    if (!node || typeof node !== 'object') {
      return
    }
    if (Array.isArray(node)) {
      for (const child of node) {
        walk(child)
      }
      return
    }
    const record = node as JiraAdfRecord
    if (record.type === 'media' || record.type === 'mediaInline') {
      collected.push(mediaAttrsFromRecord(record))
    }
    walk(record.content)
  }

  walk(value)
  return collected
}

function renderMediaMarkdown(
  record: JiraAdfRecord,
  options: AdfToMarkdownOptions | undefined
): string {
  const attrs = mediaAttrsFromRecord(record)
  const resolved = options?.resolveMedia?.(attrs)
  if (resolved) {
    return resolved
  }
  if (attrs.url && /^https?:\/\//i.test(attrs.url)) {
    const safeUrl = escapeMarkdownLinkDestination(attrs.url)
    if (!safeUrl) {
      return unresolvedMediaPlaceholder(attrs)
    }
    return `![${escapeMarkdownAlt(attrs.alt?.trim() || 'Image')}](${safeUrl})`
  }
  const href = escapeMarkdownLinkDestination(attrs.href ?? '')
  return href
    ? `[${escapeMarkdownAlt(attrs.alt || 'Image')}](${href})`
    : unresolvedMediaPlaceholder(attrs)
}

function renderInline(value: unknown, options?: AdfToMarkdownOptions, heading = false): string {
  return renderAdfInline(
    asArray(value),
    (node) => renderMediaMarkdown(node, options),
    options?.inTable,
    heading
  )
}

function joinBlocks(blocks: MarkdownBlock[]): string {
  return blocks
    .map((block) => block.text)
    .filter((text) => text.length > 0)
    .join('\n\n')
}

function renderBlocks(content: unknown, options?: AdfToMarkdownOptions): MarkdownBlock[] {
  const blocks: MarkdownBlock[] = []
  let delimiter: '.' | ')' = '.'
  let bullet: '-' | '+' = '-'
  for (const node of asArray(content)) {
    const block = renderBlock(node, options, delimiter, bullet)
    if (!block.text) {
      continue
    }
    blocks.push(block)
    // Blank lines alone don't separate lists with the same Markdown marker.
    const type = asRecord(node).type
    bullet = type === 'bulletList' && bullet === '-' ? '+' : '-'
    delimiter = type === 'orderedList' && delimiter === '.' ? ')' : '.'
  }
  return blocks
}

function renderListItem(node: unknown, prefix: string, options?: AdfToMarkdownOptions): string {
  const blocks = renderBlocks(asRecord(node).content, options)
  if (blocks.length === 0) {
    return prefix.trimEnd()
  }

  const lines: string[] = []
  const continuationIndent = ' '.repeat(prefix.length)
  blocks.forEach((block, blockIndex) => {
    const blockLines = block.text.split('\n')
    if (blockIndex === 0) {
      lines.push(`${prefix}${blockLines[0] ?? ''}`)
      blockLines.slice(1).forEach((line) => {
        lines.push(line ? `${continuationIndent}${line}` : '')
      })
      return
    }

    // Markdown reads a numbered list right under text as more text unless it starts at 1.
    const needsBlankLine =
      block.kind === 'list' ? /^(?!1\.)\d/.test(block.text) : !block.text.startsWith('```')
    if (needsBlankLine) {
      lines.push('')
    }
    blockLines.forEach((line) => {
      lines.push(line ? `${continuationIndent}${line}` : '')
    })
  })

  return lines.join('\n')
}

function renderList(
  record: JiraAdfRecord,
  marker: '-' | '+' | '.' | ')',
  options?: AdfToMarkdownOptions
): string {
  const ordered = marker === '.' || marker === ')'
  const order = asRecord(record.attrs).order
  const start =
    ordered && typeof order === 'number' && Number.isInteger(order) && order >= 0 ? order : 1
  return asArray(record.content)
    .map((item, index) =>
      renderListItem(item, ordered ? `${start + index}${marker} ` : `${marker} `, options)
    )
    .join('\n')
}

function renderCodeBlock(record: JiraAdfRecord, options?: AdfToMarkdownOptions): MarkdownBlock {
  const text = asArray(record.content)
    .map((child) => asString(asRecord(child).text))
    .join('')
  if (options?.inTable) {
    const lines = text.split(/\r\n?|\n/).map((line) => {
      // GFM cannot hold a backslash before a pipe in cell code, so that line stays plain text.
      const marks = line.includes('\\|') ? [] : [{ type: 'code' }]
      return line.trim() ? renderInline([{ type: 'text', text: line, marks }], options) : ''
    })
    return { kind: 'block', text: lines.join('<br>') }
  }
  let longest = 2
  for (const match of text.matchAll(/`+/g)) {
    longest = Math.max(longest, match[0].length)
  }
  const fence = '`'.repeat(longest + 1)
  const language = asString(asRecord(record.attrs).language).replace(/[\r\n`]/g, '')
  return { kind: 'block', text: `${fence}${language}\n${text}\n${fence}` }
}

function renderBlockquote(record: JiraAdfRecord, options?: AdfToMarkdownOptions): MarkdownBlock {
  const text = joinBlocks(renderBlocks(record.content, options))
  return {
    kind: 'block',
    text: text
      .split('\n')
      .map((line) => (line ? `> ${line}` : '>'))
      .join('\n')
  }
}

function renderBlock(
  node: unknown,
  options?: AdfToMarkdownOptions,
  delimiter: '.' | ')' = '.',
  bullet: '-' | '+' = '-'
): MarkdownBlock {
  if (typeof node === 'string') {
    return { kind: 'block', text: node }
  }
  if (Array.isArray(node)) {
    return { kind: 'block', text: joinBlocks(renderBlocks(node, options)) }
  }
  if (!node || typeof node !== 'object') {
    return { kind: 'block', text: '' }
  }

  const record = node as JiraAdfRecord
  const type = asString(record.type)
  if (type === 'doc') {
    return { kind: 'block', text: joinBlocks(renderBlocks(record.content, options)) }
  }
  if (type === 'paragraph') {
    return { kind: 'block', text: renderInline(record.content, options) }
  }
  if (type === 'heading' && options?.inTable) {
    const bold = asArray(record.content).map((child) => {
      const node = asRecord(child)
      return { ...node, marks: [...asArray(node.marks), { type: 'strong' }] }
    })
    return { kind: 'block', text: renderInline(bold, options) }
  }
  if (type === 'heading') {
    const prefix = '#'.repeat(headingLevel(asRecord(record.attrs).level))
    return {
      kind: 'block',
      text: `${prefix} ${renderInline(record.content, options, true).trim()}`.trim()
    }
  }
  if (type === 'bulletList') {
    return { kind: 'list', text: renderList(record, bullet, options) }
  }
  if (type === 'orderedList') {
    return { kind: 'list', text: renderList(record, delimiter, options) }
  }
  if (type === 'listItem') {
    return { kind: 'list', text: renderListItem(record, '- ', options) }
  }
  if (type === 'taskList') {
    const renderItem = (item: unknown, prefix: string) => renderListItem(item, prefix, options)
    return { kind: 'list', text: renderTaskList(record, renderItem) }
  }
  if (type === 'codeBlock') {
    return renderCodeBlock(record, options)
  }
  if (type === 'blockquote') {
    return renderBlockquote(record, options)
  }
  if (type === 'expand' || type === 'nestedExpand') {
    const title = asString(asRecord(record.attrs).title).trim()
    return {
      kind: 'block',
      text: joinBlocks([
        {
          kind: 'block',
          text: title
            ? renderInline([{ type: 'text', text: title, marks: [{ type: 'strong' }] }], options)
            : ''
        },
        ...renderBlocks(record.content, options)
      ])
    }
  }
  if (type === 'table' && !options?.inTable) {
    const renderCell = (content: unknown) =>
      joinBlocks(renderBlocks(content, { ...options, inTable: true }))
    const table = renderTable(record, renderCell)
    if (table !== null) {
      return { kind: 'block', text: table }
    }
  }
  if (type === 'rule') {
    return { kind: 'block', text: '---' }
  }
  if (type === 'mediaSingle' || type === 'mediaGroup') {
    const mediaMarkdown = joinBlocks(renderBlocks(record.content, options))
    return { kind: 'block', text: mediaMarkdown }
  }
  if (type === 'media' || type === 'mediaInline') {
    return { kind: 'block', text: renderMediaMarkdown(record, options) }
  }
  const children = asArray(record.content)
  // Why: decisionItem, caption and other inline containers hold text runs with no paragraph.
  if (children.length > 0 && children.every(isAdfInlineNode)) {
    return { kind: 'block', text: renderInline(children, options) }
  }

  return {
    kind: 'block',
    text: joinBlocks(renderBlocks(record.content, options)) || renderInline([record], options)
  }
}

export function adfToMarkdownText(value: unknown, options?: AdfToMarkdownOptions): string {
  if (typeof value === 'string') {
    return value
      .replace(/[ \t]+\n/g, '\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim()
  }
  return renderBlock(value, options).text
}
