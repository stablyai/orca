import { describe, expect, it } from 'vitest'
import {
  browserScreenshotFileName,
  browserScreenshotPageContext,
  formatBrowserScreenshotMarkdown,
  screenshotDataUrlToPngBytes
} from './browser-screenshot-to-chat'

describe('browser screenshot page context', () => {
  it('keeps the title unless it merely repeats the URL', () => {
    expect(
      browserScreenshotPageContext({ url: ' https://example.com/docs ', title: ' Docs ' })
    ).toEqual({ url: 'https://example.com/docs', title: 'Docs' })
    expect(
      browserScreenshotPageContext({ url: 'https://example.com', title: 'https://example.com' })
    ).toEqual({ url: 'https://example.com', title: '' })
    expect(browserScreenshotPageContext({ url: 'https://example.com' })).toEqual({
      url: 'https://example.com',
      title: ''
    })
  })

  it('formats the context as one line naming the title and URL it has', () => {
    expect(
      formatBrowserScreenshotMarkdown({ url: 'https://example.com/docs', title: 'Docs' })
    ).toBe('Screenshot of Docs — https://example.com/docs')
    expect(formatBrowserScreenshotMarkdown({ url: 'https://example.com', title: '' })).toBe(
      'Screenshot of https://example.com'
    )
    expect(formatBrowserScreenshotMarkdown(null)).toBe('')
    expect(formatBrowserScreenshotMarkdown({ url: '', title: '' })).toBe('')
  })

  it('decodes the PNG data URL into the bytes the composer saves', () => {
    const bytes = screenshotDataUrlToPngBytes('data:image/png;base64,AAEC')
    expect(Array.from(bytes ?? [])).toEqual([0, 1, 2])
    expect(screenshotDataUrlToPngBytes('data:image/jpeg;base64,AAEC')).toBeNull()
    expect(screenshotDataUrlToPngBytes('data:image/png;base64,***')).toBeNull()
  })

  it('names the file after the page host, keeping the .png extension the chat store keeps', () => {
    expect(
      browserScreenshotFileName({ url: 'https://app.example.com/dashboard', title: 'Dashboard' })
    ).toMatch(/^app\.example\.com-screenshot-.+\.png$/)
    expect(browserScreenshotFileName({ url: 'about:blank', title: 'New Browser Tab' })).toMatch(
      /^[a-z0-9-]+-screenshot-.+\.png$/
    )
    expect(browserScreenshotFileName(null)).toMatch(/^sidebar-screenshot-.+\.png$/)
  })
})
