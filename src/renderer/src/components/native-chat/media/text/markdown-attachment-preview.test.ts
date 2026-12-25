import { expect, it } from 'vitest'
import { AttachmentTextSource } from '../../../../../../shared/attachment-text/attachment-text-source'
import {
  isAllowedAttachmentMarkdownHref,
  resolveMarkdownAttachmentPreviewState,
  type LoadedMarkdownAttachmentPreview
} from './markdown-attachment-preview'

it.each([
  ['/attachments/release-notes.md', 'file:///attachments/other.md'],
  [String.raw`C:\attachments\release-notes.md`, 'file:///D:/attachments/release-notes.md#summary'],
  [
    String.raw`\\server\share\release-notes.md`,
    'file://other-server/share/release-notes.md#summary'
  ]
])('confines attachment file links to anchors in %s', (path, otherFile) => {
  expect(isAllowedAttachmentMarkdownHref('./release-notes.md#summary', path)).toBe(true)
  expect(isAllowedAttachmentMarkdownHref('./release-notes.md', path)).toBe(false)
  expect(isAllowedAttachmentMarkdownHref('../other.md#summary', path)).toBe(false)
  expect(isAllowedAttachmentMarkdownHref(otherFile, path)).toBe(false)
})

it('accepts only drive-letter case differences in Windows attachment links', () => {
  const path = String.raw`C:\attachments\release-notes.md`
  expect(
    isAllowedAttachmentMarkdownHref('file:///c:/attachments/release-notes.md#summary', path)
  ).toBe(true)
  expect(
    isAllowedAttachmentMarkdownHref('file:///c:/attachments/Release-notes.md#summary', path)
  ).toBe(false)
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
