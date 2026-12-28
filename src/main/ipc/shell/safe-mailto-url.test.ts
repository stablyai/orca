import { describe, expect, it } from 'vitest'
import { safeMailtoUrl } from './safe-mailto-url'

describe('safeMailtoUrl', () => {
  it('keeps one recipient with optional subject and body', () => {
    expect(safeMailtoUrl('mailto:ada@example.com')).toBe('mailto:ada@example.com')
    expect(safeMailtoUrl('mailto:ada=work@example.com')).toBe('mailto:ada=work@example.com')
    expect(safeMailtoUrl('mailto:ada.work+tag=pin@example.com')).toBe(
      'mailto:ada.work+tag=pin@example.com'
    )
    expect(safeMailtoUrl('mailto:ada@example.com?Subject=Hi')).toBe(
      'mailto:ada@example.com?Subject=Hi'
    )
    expect(safeMailtoUrl('MAILTO:ada@example.com?subject=Hi%20there&body=ok')).toBe(
      'mailto:ada@example.com?subject=Hi%20there&body=ok'
    )
  })

  it.each([
    'mailto:',
    'mailto://evil.com/path',
    'mailto:ada@example.com?attach=/etc/passwd',
    'mailto:ada@example.com?subject=x&bcc=a@evil.com',
    'mailto:ada@example.com?cc=a@evil.com',
    'mailto:ada@example.com%0Abcc:a@evil.com',
    'mailto:ada@example.com?subject=a%0Db',
    'mailto:ada@example.com?subject=a%00b',
    'mailto:ada@example.com" --arg',
    "mailto:ada@example.com'x",
    'mailto:ada@example.com#frag',
    'mailto:ada@example.com,eve@example.com',
    'mailto:ada,eve@example.com',
    `mailto:ada@example.com?body=${'a'.repeat(2100)}`,
    'https://example.com'
  ])('refuses %s', (url) => {
    expect(safeMailtoUrl(url)).toBeNull()
  })
})
