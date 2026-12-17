import { expect, it } from 'vitest'
import { AttachmentTextSource } from '../../../../../../shared/attachment-text/attachment-text-source'
import {
  isAllowedAttachmentMarkdownHref,
  resolveMarkdownAttachmentPreviewState,
  type LoadedMarkdownAttachmentPreview
} from './markdown-attachment-preview'

it('confines attachment file links to anchors in the same document', () => {
  const path = '/attachments/release-notes.md'

  expect(isAllowedAttachmentMarkdownHref('./release-notes.md#summary', path)).toBe(true)
  expect(isAllowedAttachmentMarkdownHref('../other.md#summary', path)).toBe(false)
  expect(isAllowedAttachmentMarkdownHref('file:///attachments/other.md', path)).toBe(false)
})

it('keeps a failed render in source fallback until the attachment source is replaced', () => {
  const path = '/attachments/release-notes.md'
  const read = () => Promise.reject(new Error('Inline content should already be available'))
  const source = new AttachmentTextSource(path, read)
  const input = { markdown: true, text: '# Release notes', source, error: '' }
  const loadedPreview: LoadedMarkdownAttachmentPreview = { source, state: { status: 'failed' } }

  expect(resolveMarkdownAttachmentPreviewState({ ...input, loadedPreview })).toEqual({
    status: 'failed'
  })
  expect(
    resolveMarkdownAttachmentPreviewState({
      ...input,
      source: new AttachmentTextSource(path, read),
      loadedPreview
    })
  ).toEqual({ status: 'ready', content: '# Release notes' })
})
