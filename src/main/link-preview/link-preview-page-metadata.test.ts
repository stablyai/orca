import { expect, it } from 'vitest'
import { readLinkPreviewMetadata } from './link-preview-page-metadata'

it('decodes a BOM before a conflicting HTTP charset for link previews', () => {
  const html = '<title>雪</title>'
  const contentType = 'text/html; charset=windows-1252'
  const title = (body: Buffer) =>
    readLinkPreviewMetadata(body, new URL('https://example.test/'), contentType).title
  expect(title(Buffer.from(`\ufeff${html}`))).toBe('雪')
  expect(title(Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(html, 'utf16le')]))).toBe('雪')
  expect(
    title(Buffer.concat([Buffer.from([0xfe, 0xff]), Buffer.from(html, 'utf16le').swap16()]))
  ).toBe('雪')
})
