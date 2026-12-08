import { expect, it } from 'vitest'
import { isAllowedAttachmentMarkdownHref } from './markdown-attachment-preview'

it('confines attachment file links to anchors in the same document', () => {
  const path = '/attachments/release-notes.md'

  expect(isAllowedAttachmentMarkdownHref('./release-notes.md#summary', path)).toBe(true)
  expect(isAllowedAttachmentMarkdownHref('../other.md#summary', path)).toBe(false)
  expect(isAllowedAttachmentMarkdownHref('file:///attachments/other.md', path)).toBe(false)
})
