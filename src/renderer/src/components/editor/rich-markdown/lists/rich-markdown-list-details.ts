import { decodeHtmlEntities, type JSONContent, type MarkdownParseResult } from '@tiptap/core'
import { parseDetailsAttributes, renderDetailsOpeningTag } from '../details/details-markdown-html'

const DETAILS_OPEN = /^<details(?:\s|>)/i
const RAW_HTML_NODES = new Set(['rawMarkdownHtmlBlock', 'rawMarkdownHtmlInline'])

type OpenDetailsFrame = {
  index: number
  attrs: Record<string, unknown> | null
  hasRawHtml: boolean
}

function rawHtmlBlockValue(node: JSONContent): string {
  return node.type === 'rawMarkdownHtmlBlock' && typeof node.attrs?.value === 'string'
    ? node.attrs.value
    : ''
}

function hasRawHtml(node: JSONContent, disallowSuperscript = false): boolean {
  return (
    RAW_HTML_NODES.has(node.type ?? '') ||
    (disallowSuperscript && node.type === 'richMarkdownHtmlSuperscriptLink') ||
    (node.type !== 'details' &&
      (node.content?.some((child) => hasRawHtml(child, disallowSuperscript)) ?? false))
  )
}

function parseDetailsOpening(raw: string): Record<string, unknown> | null {
  if (!raw.endsWith('>')) {
    return null
  }
  const attrs = parseDetailsAttributes(raw.slice('<details'.length, -1))
  return renderDetailsOpeningTag(attrs) === raw ? attrs : null
}

function decodeSummaryCode(child: JSONContent): JSONContent {
  return child.type === 'text' && child.text && child.marks?.some((mark) => mark.type === 'code')
    ? { ...child, text: decodeHtmlEntities(child.text) }
    : child
}

function extractDetailsSummary(node: JSONContent | undefined): JSONContent[] | null {
  const content = node?.type === 'paragraph' ? node.content : undefined
  const open = content?.[0]
  const close = content?.at(-1)
  if (
    !content ||
    content.length < 2 ||
    open?.type !== 'rawMarkdownHtmlInline' ||
    open.attrs?.value !== '<summary>' ||
    close?.type !== 'rawMarkdownHtmlInline' ||
    close.attrs?.value !== '</summary>'
  ) {
    return null
  }
  const middle = content.slice(1, -1)
  return middle.some((child) => hasRawHtml(child, true)) ? null : middle.map(decodeSummaryCode)
}

function isEmptyParagraph(node: JSONContent): boolean {
  return node.type === 'paragraph' && !node.content?.length
}

function trimEmptyBodyParagraphs(nodes: JSONContent[]): JSONContent[] {
  let start = 0
  let end = nodes.length
  while (start < end && isEmptyParagraph(nodes[start])) {
    start += 1
  }
  while (end > start && isEmptyParagraph(nodes[end - 1])) {
    end -= 1
  }
  return start < end ? nodes.slice(start, end) : [{ type: 'paragraph' }]
}

/** Fold canonical raw-HTML `<details>` ranges inside a parsed list item into editable toggles. */
export function foldListItemDetails(nodes: JSONContent[]): JSONContent[] {
  if (!nodes.some((node) => rawHtmlBlockValue(node) === '</details>')) {
    return nodes
  }
  const output: JSONContent[] = []
  const stack: OpenDetailsFrame[] = []
  let folded = false
  for (const node of nodes) {
    const raw = rawHtmlBlockValue(node)
    if (DETAILS_OPEN.test(raw)) {
      const parent = stack.at(-1)
      const blocked = Boolean(parent && (!parent.attrs || parent.hasRawHtml))
      const attrs = blocked ? null : parseDetailsOpening(raw)
      stack.push({ index: output.length, attrs, hasRawHtml: false })
      output.push(node)
      continue
    }
    if (raw === '</details>' && stack.length > 0) {
      const frame = stack.pop()
      const summary =
        frame?.attrs && !frame.hasRawHtml ? extractDetailsSummary(output[frame.index + 1]) : null
      if (frame?.attrs && summary) {
        const body = trimEmptyBodyParagraphs(output.slice(frame.index + 2))
        output.length = frame.index
        output.push({
          type: 'details',
          attrs: frame.attrs,
          content: [
            { type: 'detailsSummary', content: summary },
            { type: 'detailsContent', content: body }
          ]
        })
        folded = true
        continue
      }
      const parent = stack.at(-1)
      if (parent) {
        parent.hasRawHtml = true
      }
      output.push(node)
      continue
    }
    const current = stack.at(-1)
    if (
      current?.attrs &&
      output.length > current.index + 1 &&
      !current.hasRawHtml &&
      hasRawHtml(node)
    ) {
      current.hasRawHtml = true
    }
    output.push(node)
  }
  return folded && stack.length === 0 ? output : nodes
}

export function withListItemDetails(parsed: MarkdownParseResult): MarkdownParseResult {
  if (Array.isArray(parsed) || !('type' in parsed) || !parsed.content) {
    return parsed
  }
  const content = foldListItemDetails(parsed.content)
  return content === parsed.content ? parsed : { ...parsed, content }
}
