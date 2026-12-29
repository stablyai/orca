import type { MarkdownDocument } from '#shared/file-listing/file-document'
import {
  linkMarkdownDocLinks,
  resolveMarkdownDocLink as resolveSharedMarkdownDocLink,
  type MarkdownDocLinkResolution,
  type MarkdownDocumentIndex
} from '#shared/markdown/markdown-doc-links'
import { slug as slugMarkdownHeading } from 'github-slugger'
import { markMarkdownDocumentListUsed } from './markdown-document-list-use'

export function getMarkdownDocCompletionTarget(
  { relativePath }: MarkdownDocument,
  defaultTarget: string
): string {
  // The parser treats the first pipe as the alias separator and rejects brackets.
  return defaultTarget.includes('#') && !/[[\]|]/.test(relativePath) ? relativePath : defaultTarget
}

export function getMarkdownDocLinkAnchor(heading: string | null): string | null {
  return heading ? slugMarkdownHeading(heading) : null
}

export function resolveMarkdownDocLink(
  target: string,
  index: MarkdownDocumentIndex
): MarkdownDocLinkResolution {
  markMarkdownDocumentListUsed(index.documents)
  return resolveSharedMarkdownDocLink(target, index)
}

export function remarkMarkdownDocLinks(): typeof linkMarkdownDocLinks {
  return linkMarkdownDocLinks
}
