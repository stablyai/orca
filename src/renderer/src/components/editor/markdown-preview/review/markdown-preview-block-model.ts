import React from 'react'
import { isWhitespaceCode } from '#shared/text/whitespace-code'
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
  const canNestAnnotations = node?.tagName === 'blockquote' || node?.tagName === 'li'
  return {
    startLine,
    endLine: Math.max(startLine, endLine),
    nestedNodes: canNestAnnotations ? node.children : undefined
  }
}

// Stop collecting once we exceed MAX_CARD_QUOTE_LENGTH (60) normalized code units so truncation triggers accurately.
const MAX_PREVIEW_QUOTE_NORMALIZED_CHARS = 62

type PreviewQuoteCollector = {
  normalized: string
  pendingWhitespace: boolean
}

function appendNormalizedText(raw: string, collector: PreviewQuoteCollector): void {
  for (
    let i = 0;
    i < raw.length && collector.normalized.length < MAX_PREVIEW_QUOTE_NORMALIZED_CHARS;
    i += 1
  ) {
    const code = raw.charCodeAt(i)
    if (isWhitespaceCode(code)) {
      if (collector.normalized.length > 0) {
        collector.pendingWhitespace = true
      }
      continue
    }
    if (collector.pendingWhitespace) {
      collector.normalized += ' '
      collector.pendingWhitespace = false
      if (collector.normalized.length >= MAX_PREVIEW_QUOTE_NORMALIZED_CHARS) {
        break
      }
    }
    // Keep surrogate pairs intact when the limit lands on a high surrogate.
    if (code >= 0xd800 && code <= 0xdbff && i + 1 < raw.length) {
      const next = raw.charCodeAt(i + 1)
      if (next >= 0xdc00 && next <= 0xdfff) {
        collector.normalized += raw.slice(i, i + 2)
        i += 1
        continue
      }
    }
    collector.normalized += raw.charAt(i)
  }
}

function appendPreviewReactText(node: React.ReactNode, collector: PreviewQuoteCollector): void {
  if (collector.normalized.length >= MAX_PREVIEW_QUOTE_NORMALIZED_CHARS) {
    return
  }
  if (typeof node === 'string' || typeof node === 'number') {
    appendNormalizedText(String(node), collector)
    return
  }
  if (!node || typeof node === 'boolean') {
    return
  }
  if (Array.isArray(node)) {
    for (
      let i = 0;
      i < node.length && collector.normalized.length < MAX_PREVIEW_QUOTE_NORMALIZED_CHARS;
      i += 1
    ) {
      if (i > 0 && collector.normalized.length > 0) {
        collector.pendingWhitespace = true
      }
      appendPreviewReactText(node[i], collector)
    }
    return
  }
  if (!React.isValidElement(node)) {
    return
  }
  const props = node.props as { alt?: unknown; children?: React.ReactNode }
  if (typeof props.alt === 'string' && props.alt.trim()) {
    appendPreviewReactText(props.alt, collector)
    return
  }
  appendPreviewReactText(props.children, collector)
}

export type MarkdownPreviewAnnotationQuote = { cardText: string; isCut: boolean }

export function getMarkdownPreviewAnnotationQuote(
  node: React.ReactNode
): MarkdownPreviewAnnotationQuote | undefined {
  const collector: PreviewQuoteCollector = { normalized: '', pendingWhitespace: false }
  appendPreviewReactText(node, collector)
  const cardText = formatMarkdownReviewCardQuote(collector.normalized)
  return cardText === undefined ? undefined : { cardText, isCut: cardText !== collector.normalized }
}

export function hasMarkdownPreviewNestedBlock(
  node: MarkdownPreviewPositionNode | undefined
): boolean {
  const blockTags = new Set(['p', 'pre', 'table', 'blockquote', 'ul', 'ol'])
  return Boolean(node?.children?.some((child) => child.tagName && blockTags.has(child.tagName)))
}

// A quote or list item keeps its own controls, but only the innermost annotated block shows the card.
export function hasNestedAnnotationAtLine(
  children: MarkdownPreviewPositionNode[],
  line: number
): boolean {
  return children.some((child) => {
    const { tagName } = child
    // A collapsed section would hide the only card.
    if (!tagName || tagName === 'details') {
      return false
    }
    const range = getMarkdownPreviewBlockRange(child)
    if (range) {
      if (line < range.startLine || line > range.endLine) {
        return false
      }
      if (/^(p|pre|table|blockquote|h[1-6])$/.test(tagName)) {
        return true
      }
      if (tagName === 'li' && !hasMarkdownPreviewNestedBlock(child)) {
        return true
      }
    }
    return child.children && hasNestedAnnotationAtLine(child.children, line)
  })
}
