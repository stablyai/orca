import type { Literal, PhrasingContent } from 'mdast'
import { splitAtProseUrlTerminators } from '#shared/text/prose-url-boundary'
import { httpCandidateNormalizer, type HttpLinkSpan } from './adf-http-link'
import { bareEmailSpans } from './adf-bare-email'
import { escapeMarkdownTextLinkDestination } from './adf-media-destination'
import { adfChildren, adfRecord, adfString } from './adf-nodes'
import { renderInlineMarkdown } from './adf-inline-markdown'

type JiraMarkdownLiteral = Literal & {
  type: 'jiraMedia' | 'jiraAutolink'
  value: string
  url?: string
}
declare module 'mdast' {
  // oxlint-disable-next-line typescript/consistent-type-definitions -- Module augmentation requires declaration merging.
  interface RootContentMap {
    jiraMedia: JiraMarkdownLiteral
    jiraAutolink: JiraMarkdownLiteral
  }
  // oxlint-disable-next-line typescript/consistent-type-definitions -- Module augmentation requires declaration merging.
  interface PhrasingContentMap {
    jiraMedia: JiraMarkdownLiteral
    jiraAutolink: JiraMarkdownLiteral
  }
}
type Wrapper = Extract<PhrasingContent, { type: 'strong' | 'emphasis' | 'delete' | 'link' }>
type MediaRenderer = (node: Record<string, unknown>) => string
const BARE_HTTP = /https?:\/\/[^\s<>]+|www\.[^\s<>]+/giu

function httpSpans(value: string): HttpLinkSpan[] {
  const spans: HttpLinkSpan[] = []
  let offset = 0
  for (const [pieceIndex, piece] of splitAtProseUrlTerminators(value).entries()) {
    if (pieceIndex % 2 === 0) {
      for (const match of piece.matchAll(BARE_HTTP)) {
        // Piece starts are confirmed boundaries; predecessor checks still apply inside each piece.
        const span = httpCandidateNormalizer.normalize(
          piece,
          match.index,
          match.index + match[0].length
        )
        if (span) {
          spans.push({ ...span, start: offset + span.start, end: offset + span.end })
        }
      }
    }
    offset += piece.length
  }
  return spans
}

function proseNodes(value: string): PhrasingContent[] {
  const result: PhrasingContent[] = []
  const urls = httpSpans(value)
  const emails = bareEmailSpans(value)
  let urlIndex = 0
  let emailIndex = 0
  let offset = 0
  while (urlIndex < urls.length || emailIndex < emails.length) {
    const url = urls[urlIndex]
    const email = emails[emailIndex]
    const next =
      url && (!email || url.start <= email.start) ? urls[urlIndex++] : emails[emailIndex++]
    if (!next || next.start < offset) {
      continue
    }
    if (next.start > offset) {
      result.push({ type: 'text', value: value.slice(offset, next.start) })
    }
    const label = value.slice(next.start, next.end)
    result.push({ type: 'jiraAutolink', value: label, url: next.url })
    offset = next.end
  }
  if (offset < value.length) {
    result.push({ type: 'text', value: value.slice(offset) })
  }
  return result
}

function smartLinkNodes(url: string): PhrasingContent[] {
  const nodes = proseNodes(url)
  // Jira supplies the whole destination, including punctuation that would end a URL in prose.
  if (nodes.length > 1 && /^https?:\/\//i.test(url)) {
    return [{ type: 'link', url, children: [{ type: 'text', value: url }] }]
  }
  return nodes
}

function appendWrapped(
  target: PhrasingContent[],
  wrappers: Wrapper[],
  children: PhrasingContent[]
): void {
  const [wrapper, ...rest] = wrappers
  if (!wrapper) {
    target.push(...children)
    return
  }
  const last = target.at(-1)
  if (
    last?.type === wrapper.type &&
    'children' in last &&
    (last.type !== 'link' || (wrapper.type === 'link' && last.url === wrapper.url))
  ) {
    appendWrapped(last.children, rest, children)
  } else {
    wrapper.children = []
    appendWrapped(wrapper.children, rest, children)
    target.push(wrapper)
  }
}

const trailingWhitespaceReader = {
  read: (value: string, index: number): string => value[index]
}

function trailingWhitespaceStart(value: string): number {
  let end = value.length
  while (end > 0 && /^\s$/u.test(trailingWhitespaceReader.read(value, end - 1))) {
    end--
  }
  return end
}

function normalizedStyles(nodes: PhrasingContent[]): PhrasingContent[] {
  const normalized = nodes.flatMap((node): PhrasingContent[] => {
    if (!('children' in node)) {
      return [node]
    }
    node.children = normalizedStyles(node.children)
    if (!['strong', 'emphasis', 'delete'].includes(node.type)) {
      return [node]
    }
    const first = node.children[0]
    const last = node.children.at(-1)
    const leading = first?.type === 'text' ? (/^\s+/.exec(first.value)?.[0] ?? '') : ''
    if (first?.type === 'text') {
      first.value = first.value.slice(leading.length)
    }
    const trailing =
      last?.type === 'text' ? last.value.slice(trailingWhitespaceStart(last.value)) : ''
    if (last?.type === 'text' && trailing) {
      last.value = last.value.slice(0, -trailing.length)
    }
    node.children = node.children.filter((child) => child.type !== 'text' || child.value !== '')
    return [
      ...(leading ? [{ type: 'text' as const, value: leading }] : []),
      ...(node.children.length ? [node] : []),
      ...(trailing ? [{ type: 'text' as const, value: trailing }] : [])
    ]
  })
  const result: PhrasingContent[] = []
  for (const node of normalized) {
    const previous = result.at(-1)
    if (
      (node.type === 'text' && previous?.type === 'text') ||
      (node.type === 'inlineCode' && previous?.type === 'inlineCode')
    ) {
      previous.value += node.value
    } else {
      result.push(node)
    }
  }
  return result
}

// Split text with identical marks must be scanned whole, or a URL across the split loses its tail.
function joinedTextRuns(children: unknown[]): Record<string, unknown>[] {
  const runs: Record<string, unknown>[] = []
  let previousMarks = ''
  for (const child of children) {
    const node = adfRecord(child)
    const previous = runs.at(-1)
    const text = typeof node.text === 'string' ? node.text : undefined
    const marks = text === undefined ? '' : JSON.stringify(node.marks ?? [])
    if (text !== undefined && typeof previous?.text === 'string' && marks === previousMarks) {
      runs[runs.length - 1] = { type: 'text', text: previous.text + text, marks: previous.marks }
    } else {
      runs.push(node)
    }
    previousMarks = marks
  }
  return runs
}

/** Render the text an ADF `date` node represents (`YYYY-MM-DD`), or null if it has no valid timestamp. */
export function adfDateText(node: unknown): string | null {
  const record = adfRecord(node)
  if (record.type !== 'date') {
    return null
  }
  const timestamp = adfString(adfRecord(record.attrs).timestamp).trim()
  if (!/^-?\d+$/.test(timestamp)) {
    return null
  }
  const date = new Date(Number(timestamp))
  if (!Number.isFinite(date.getTime())) {
    return null
  }
  return date.toISOString().split('T')[0]
}

type TextRun = {
  node: Record<string, unknown>
  marks: Record<string, unknown>[]
  script: unknown
}

function inlineRuns(value: unknown): TextRun[] {
  return joinedTextRuns(adfChildren(value)).map((node) => {
    const marks = adfChildren(node.marks).map(adfRecord)
    const subsup = marks.find((mark) => mark.type === 'subsup')
    const script = typeof node.text === 'string' ? adfRecord(subsup?.attrs).type : undefined
    return { node, marks, script }
  })
}

type Subscript = { end: number; numeric: boolean }

/** One notation for the whole subscript, even across changes in inline styles. */
function subscriptFrom(runs: readonly TextRun[], start: number): Subscript {
  let end = start
  let numeric = true
  while (runs[end]?.script === 'sub') {
    numeric &&= /^[\d\s]*$/.test(adfString(runs[end].node.text))
    end++
  }
  return { end, numeric }
}

type TextStyle = { isCode: boolean; url: string | null; wrappers: Wrapper[] }

function textStyleOf(marks: readonly Record<string, unknown>[]): TextStyle {
  const types = new Set(marks.map((mark) => mark.type))
  const link = marks.find((mark) => mark.type === 'link')
  const url = escapeMarkdownTextLinkDestination(adfString(adfRecord(link?.attrs).href))
  const isCode = types.has('code')
  const wrappers: Wrapper[] = []
  if (!isCode) {
    if (types.has('strong')) {
      wrappers.push({ type: 'strong', children: [] })
    }
    if (types.has('em')) {
      wrappers.push({ type: 'emphasis', children: [] })
    }
    if (types.has('strike')) {
      wrappers.push({ type: 'delete', children: [] })
    }
  }
  if (url) {
    wrappers.push({ type: 'link', url, children: [] })
  }
  return { isCode, url, wrappers }
}

function styledTextNodes(text: string, { isCode, url }: TextStyle): PhrasingContent[] {
  if (isCode) {
    return [{ type: 'inlineCode', value: text }]
  }
  return url ? [{ type: 'text', value: text }] : proseNodes(text)
}

/** Markdown has no superscript, and 10^6 must not read as 106. */
function markRaised(content: PhrasingContent[]): void {
  const [first] = content
  if (first && (first.type === 'text' || first.type === 'inlineCode')) {
    first.value = first.value.replace(/\S|$/, '^$&')
  } else {
    content.unshift({ type: 'text', value: '^' })
  }
}

function nonTextNodes(
  node: Record<string, unknown>,
  renderMedia: MediaRenderer,
  inTable: boolean
): PhrasingContent[] {
  if (node.type === 'hardBreak') {
    return [inTable ? { type: 'html', value: '<br>' } : { type: 'break' }]
  }
  if (node.type === 'media' || node.type === 'mediaInline') {
    return [{ type: 'jiraMedia', value: renderMedia(node) }]
  }
  if (node.type === 'date') {
    const dateText = adfDateText(node)
    return dateText === null ? [] : [{ type: 'text', value: dateText }]
  }
  const attrs = adfRecord(node.attrs)
  const text = adfString(attrs.text) || adfString(attrs.shortName)
  const url = adfString(attrs.url)
  if (text) {
    return proseNodes(text)
  }
  return url ? smartLinkNodes(url) : adfInlineNodes(node.content, renderMedia, inTable)
}

function adfInlineNodes(
  value: unknown,
  renderMedia: MediaRenderer,
  inTable = false
): PhrasingContent[] {
  const result: PhrasingContent[] = []
  const runs = inlineRuns(value)
  let subscript: Subscript = { end: 0, numeric: false }
  let raised = false
  for (const [index, { node, marks, script }] of runs.entries()) {
    const wasRaised: boolean = raised
    // A lone raised space gets no mark, so the text after it still needs one.
    raised = script === 'sup' && (wasRaised || adfString(node.text).trim() !== '')
    if (typeof node.text !== 'string') {
      result.push(...nonTextNodes(node, renderMedia, inTable))
      continue
    }
    const style = textStyleOf(marks)
    if (script === 'sub' && index >= subscript.end && node.text.trim()) {
      subscript = subscriptFrom(runs, index)
      if (!subscript.numeric) {
        result.push({ type: 'text', value: '_(' })
      }
    }
    const text =
      index < subscript.end && subscript.numeric
        ? node.text.replace(/\d/g, (digit) => '₀₁₂₃₄₅₆₇₈₉'[Number(digit)])
        : node.text
    const content = styledTextNodes(text, style)
    // Added after links are found.
    if (raised && !wasRaised) {
      markRaised(content)
    }
    appendWrapped(result, style.wrappers, content)
    if (index + 1 === subscript.end && !subscript.numeric) {
      result.push({ type: 'text', value: ')' })
    }
  }
  return normalizedStyles(result)
}

export function renderAdfInline(
  value: unknown,
  renderMedia: MediaRenderer,
  inTable = false,
  heading = false
): string {
  // A Markdown heading ends at its first newline, so its line breaks are `<br>`, as in tables.
  const nodes = adfInlineNodes(value, renderMedia, inTable || heading)
  return renderInlineMarkdown(nodes, inTable, heading)
}
