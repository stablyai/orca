import type * as React from 'react'
import {
  fileUrlToAbsolutePath,
  resolveMarkdownPreviewHref
} from '@/components/editor/markdown/link-routing/markdown-preview-links'
import { filesystemPathToFileUri } from '../../../../../../shared/file-links/file-uri-path'
import {
  ATTACHMENT_TEXT_BLOCK_BYTES,
  type AttachmentTextSource
} from '../../../../../../shared/attachment-text/attachment-text-source'

// Cap automatic full-text Markdown preview at 1 MiB (matching CSV grid); larger files open in paged source mode.
export const MARKDOWN_ATTACHMENT_PREVIEW_MAX_BYTES = 1024 * 1024

export class MarkdownAttachmentPreviewTooLargeError extends Error {
  constructor() {
    super('This Markdown file is too large to preview.')
    this.name = 'MarkdownAttachmentPreviewTooLargeError'
  }
}

export type MarkdownAttachmentPreviewState =
  | { status: 'disabled' }
  | { status: 'loading' }
  | { status: 'ready'; content: string }
  | { status: 'too-large' }
  | { status: 'failed' }

export type LoadedMarkdownAttachmentPreview = {
  source: AttachmentTextSource
  state: Extract<MarkdownAttachmentPreviewState, { status: 'ready' | 'too-large' | 'failed' }>
}

function inlineMarkdownPreviewState(
  text: string,
  maxBytes: number
): Extract<MarkdownAttachmentPreviewState, { status: 'ready' | 'too-large' | 'failed' }> {
  if (new TextEncoder().encode(text).length > maxBytes) {
    return { status: 'too-large' }
  }
  if (text.includes('\0')) {
    return { status: 'failed' }
  }
  return { status: 'ready', content: text }
}

export function resolveMarkdownAttachmentPreviewState({
  markdown,
  text,
  source,
  error,
  loadedPreview,
  maxBytes = MARKDOWN_ATTACHMENT_PREVIEW_MAX_BYTES
}: {
  markdown: boolean
  text?: string
  source: AttachmentTextSource
  error: string
  loadedPreview: LoadedMarkdownAttachmentPreview | null
  maxBytes?: number
}): MarkdownAttachmentPreviewState {
  if (!markdown) {
    return { status: 'disabled' }
  }
  if (loadedPreview?.source === source) {
    return loadedPreview.state
  }
  if (text !== undefined) {
    return inlineMarkdownPreviewState(text, maxBytes)
  }
  if (source.size === null) {
    return error ? { status: 'failed' } : { status: 'loading' }
  }
  if (source.size > maxBytes) {
    return { status: 'too-large' }
  }
  if (source.size <= ATTACHMENT_TEXT_BLOCK_BYTES) {
    const firstBlock = source.cachedBlock(0)
    if (firstBlock !== undefined) {
      return { status: 'ready', content: firstBlock.join('') }
    }
  }
  if (error) {
    return { status: 'failed' }
  }
  return { status: 'loading' }
}

export async function readMarkdownAttachmentPreviewText(
  source: AttachmentTextSource,
  maxBytes: number = MARKDOWN_ATTACHMENT_PREVIEW_MAX_BYTES
): Promise<string> {
  if (source.size === null) {
    await source.chunk(0, 1)
  }
  if (source.size! > maxBytes) {
    throw new MarkdownAttachmentPreviewTooLargeError()
  }
  const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
  const parts: string[] = []
  let totalBytes = 0
  for await (const bytes of source.bytes()) {
    totalBytes += bytes.length
    if (totalBytes > maxBytes) {
      throw new MarkdownAttachmentPreviewTooLargeError()
    }
    const decoded = decoder.decode(bytes, { stream: true })
    if (decoded.includes('\0')) {
      throw new Error('This file cannot be previewed as text. Save it to open it in another app.')
    }
    parts.push(decoded)
  }
  const tail = decoder.decode()
  if (tail.includes('\0')) {
    throw new Error('This file cannot be previewed as text. Save it to open it in another app.')
  }
  parts.push(tail)
  source.assertCurrent()
  return parts.join('')
}

/** Allow external HTTP(S) URLs and in-document anchors; block local/relative file navigation inside an isolated attachment modal. */
export function isAllowedAttachmentMarkdownHref(
  href: string | undefined,
  filePath: string
): boolean {
  if (!href || href.startsWith('#')) {
    return true
  }
  const resolved = resolveMarkdownPreviewHref(href, filePath)
  if (!resolved) {
    return false
  }
  if (resolved.protocol === 'http:' || resolved.protocol === 'https:') {
    return true
  }
  if (resolved.protocol !== 'file:' || !resolved.hash) {
    return false
  }
  const documentUrl = URL.parse(filesystemPathToFileUri(filePath))
  const linkPath = fileUrlToAbsolutePath(resolved)
  return (
    documentUrl !== null && linkPath !== null && linkPath === fileUrlToAbsolutePath(documentUrl)
  )
}

export function handleAttachmentMarkdownClickCapture(
  event: React.MouseEvent<HTMLDivElement>,
  filePath: string
): void {
  const link = event.target instanceof Element ? event.target.closest('a') : null
  if (!link || !event.currentTarget.contains(link)) {
    return
  }
  const href = link.getAttribute('href') ?? link.getAttribute('xlink:href') ?? undefined
  if (!isAllowedAttachmentMarkdownHref(href, filePath)) {
    event.preventDefault()
    event.stopPropagation()
  }
}
