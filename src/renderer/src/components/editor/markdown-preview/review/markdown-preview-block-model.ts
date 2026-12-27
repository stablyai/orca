import React from 'react'
import { sliceAtCodeUnitLimit } from '#shared/text/surrogate-safe-text-slice'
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

// Matches MAX_CARD_QUOTE_LENGTH (60) with room for leading/repeated whitespace collapse.
const MAX_PREVIEW_QUOTE_SCAN_CHARS = 240

function appendPreviewReactText(
  node: React.ReactNode,
  parts: string[],
  budget: { remaining: number }
): void {
  if (budget.remaining <= 0) {
    return
  }
  if (typeof node === 'string' || typeof node === 'number') {
    const raw = String(node)
    const text = parts.length === 0 ? raw.trimStart() : raw
    if (!text) {
      return
    }
    if (text.length > budget.remaining) {
      parts.push(sliceAtCodeUnitLimit(text, budget.remaining))
      budget.remaining = 0
    } else {
      parts.push(text)
      budget.remaining -= text.length
    }
    return
  }
  if (!node || typeof node === 'boolean') {
    return
  }
  if (Array.isArray(node)) {
    for (let i = 0; i < node.length && budget.remaining > 0; i += 1) {
      if (i > 0) {
        parts.push(' ')
      }
      appendPreviewReactText(node[i], parts, budget)
    }
    return
  }
  if (!React.isValidElement(node)) {
    return
  }
  const props = node.props as { alt?: unknown; children?: React.ReactNode }
  if (typeof props.alt === 'string' && props.alt.trim()) {
    appendPreviewReactText(props.alt, parts, budget)
    return
  }
  appendPreviewReactText(props.children, parts, budget)
}

export function getMarkdownPreviewAnnotationQuote(node: React.ReactNode): string | undefined {
  const parts: string[] = []
  appendPreviewReactText(node, parts, { remaining: MAX_PREVIEW_QUOTE_SCAN_CHARS })
  return formatMarkdownReviewCardQuote(parts.join(''))
}

export function hasMarkdownPreviewNestedBlock(
  node: MarkdownPreviewPositionNode | undefined
): boolean {
  const blockTags = new Set(['p', 'pre', 'table', 'blockquote', 'ul', 'ol'])
  return Boolean(node?.children?.some((child) => child.tagName && blockTags.has(child.tagName)))
}
