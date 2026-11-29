import { describe, expect, it } from 'vitest'
import { bodyText, type Part } from './google-gmail-message'

const text = (mimeType: string, value: string, filename?: string): Part => ({
  mimeType,
  ...(filename ? { filename } : {}),
  body: { data: Buffer.from(value, 'utf-8').toString('base64url') }
})

// A sender whose plain part is a stub and whose content is only in the HTML part.
const STUB_PLAIN = 'Your report is in the HTML version of this email.'
const HTML = '<p>3 players:</p><ul><li>Ana &amp; Bo</li><li>Cy</li></ul>'
const mixed: Part = {
  mimeType: 'multipart/mixed',
  parts: [
    {
      mimeType: 'multipart/alternative',
      parts: [text('text/plain', STUB_PLAIN), text('text/html', HTML)]
    },
    text('text/html', '<p>attached page</p>', 'page.html')
  ]
}

describe('bodyText', () => {
  it('keeps the plain part by default and reads the HTML part on request', () => {
    expect(bodyText(mixed)).toBe(STUB_PLAIN)
    expect(bodyText(mixed, 'plain')).toBe(STUB_PLAIN)
    expect(bodyText(mixed, 'html-text')).toBe('3 players:\n- Ana & Bo\n- Cy')
    expect(bodyText(mixed, 'html')).toBe(HTML)
  })

  it('falls back to the part that has text', () => {
    const plainOnly = text('text/plain', 'just text')
    const imageOnlyHtml: Part = {
      mimeType: 'multipart/alternative',
      parts: [text('text/plain', 'just text'), text('text/html', '<img src="cid:logo">')]
    }
    const htmlOnly = text('text/html', '<b>only</b> html')
    for (const format of ['plain', 'html-text', 'html'] as const) {
      expect(bodyText(plainOnly, format)).toBe('just text')
    }
    expect(bodyText(imageOnlyHtml, 'html-text')).toBe('just text')
    expect(bodyText(htmlOnly, 'plain')).toBe('only html')
    expect(bodyText(htmlOnly, 'html-text')).toBe('only html')
    expect(bodyText(htmlOnly, 'html')).toBe('<b>only</b> html')
  })
})
