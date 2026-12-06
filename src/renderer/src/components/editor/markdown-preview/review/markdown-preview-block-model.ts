import type { Element } from 'hast'
import React from 'react'
import { formatMarkdownReviewCardQuote } from '@/lib/editor/markdown/review-notes/markdown-review-notes'
import type {
  MarkdownPreviewBlockRange,
  MarkdownPreviewPositionNode
} from '../render-tree/markdown-preview-types'

export function getMarkdownPreviewBlockRange(
  node: MarkdownPreviewPositionNode | undefined
): MarkdownPreviewBlockRange | null {
  const startLine = node?.position?.start?.line
  const endLine = node?.position?.end?.line
  if (!Number.isInteger(startLine) || !Number.isInteger(endLine)) {
    return null
  }
  if (typeof startLine !== 'number' || typeof endLine !== 'number' || startLine < 1) {
    return null
  }
  return { startLine, endLine: Math.max(startLine, endLine) }
}

function getMarkdownPreviewReactText(node: React.ReactNode): string {
  if (typeof node === 'string' || typeof node === 'number') {
    return String(node)
  }
  if (!node || typeof node === 'boolean') {
    return ''
  }
  if (Array.isArray(node)) {
    return node.map(getMarkdownPreviewReactText).join(' ')
  }
  if (!React.isValidElement(node)) {
    return ''
  }
  const props = node.props as { alt?: unknown; children?: React.ReactNode }
  if (typeof props.alt === 'string' && props.alt.trim()) {
    return props.alt
  }
  return getMarkdownPreviewReactText(props.children)
}

export function getMarkdownPreviewAnnotationQuote(node: React.ReactNode): string | undefined {
  return formatMarkdownReviewCardQuote(getMarkdownPreviewReactText(node))
}

/** Source-line gutter props for a rendered block; a quote's paragraphs carry their own numbers. */
export function getMarkdownPreviewLineNumberProps(
  tagName: string,
  startLine: number,
  style: React.CSSProperties | undefined
): Record<string, unknown> {
  if (tagName === 'blockquote') {
    return {}
  }
  if (tagName === 'table') {
    // Why: Chromium places a table's out-of-flow ::before below its header, so the first header
    // cell draws the number, reading it through an inherited custom property.
    return { style: { ...style, '--md-table-line-number': `"${startLine}"` } }
  }
  return { 'data-line-number': startLine }
}

const LIST_ITEM_LEADING_BLOCK_TAGS = new Set([
  'p',
  'pre',
  'table',
  'blockquote',
  'ul',
  'ol',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6'
])

/** Undefined when the item opens with its own block, which shows the number instead. */
export function getMarkdownPreviewListItemLineNumber(
  node: Element | undefined
): number | undefined {
  const lead = node?.children.find(
    (child) => child.type === 'element' || (child.type === 'text' && child.value.trim() !== '')
  )
  if (lead?.type === 'element' && LIST_ITEM_LEADING_BLOCK_TAGS.has(lead.tagName)) {
    return undefined
  }
  return getMarkdownPreviewBlockRange(node)?.startLine
}

export function hasMarkdownPreviewNestedBlock(
  node: MarkdownPreviewPositionNode | undefined
): boolean {
  const blockTags = new Set(['p', 'pre', 'table', 'blockquote', 'ul', 'ol'])
  return Boolean(node?.children?.some((child) => child.tagName && blockTags.has(child.tagName)))
}
