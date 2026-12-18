import { describe, expect, it } from 'vitest'
import { matchBrowserPasswordEntries, toBrowserPasswordOrigin } from './browser-password-origin'

describe('toBrowserPasswordOrigin', () => {
  it('rejects hostnames containing raw or percent-encoded commas while keeping commas in path/query/userinfo', () => {
    expect(toBrowserPasswordOrigin('https://example.com,https://app.example.com')).toBeNull()
    expect(toBrowserPasswordOrigin('https://example.com%2Cfoo')).toBeNull()
    expect(toBrowserPasswordOrigin('https://example,com')).toBeNull()
    expect(toBrowserPasswordOrigin('https://example.com/a,b?x=1,2')).toBe('https://example.com')
    expect(toBrowserPasswordOrigin('https://alice,pw:secret@example.com/login')).toBe(
      'https://example.com'
    )
  })
})

describe('matchBrowserPasswordEntries', () => {
  const entry = (id: string, origin: string, updatedAt = 0, lastUsedAt: number | null = null) => ({
    id,
    origin,
    updatedAt,
    lastUsedAt
  })

  it('splits exact and same-site matches and never crosses scheme or port', () => {
    const entries = [
      entry('exact', 'https://login.example.com'),
      entry('sibling', 'https://www.example.com'),
      entry('http', 'http://login.example.com'),
      entry('port', 'https://www.example.com:8443'),
      entry('other', 'https://example.org'),
      entry('pages-sibling', 'https://bob.github.io')
    ]
    const result = matchBrowserPasswordEntries(entries, 'https://login.example.com')
    expect(result.exact.map((e) => e.id)).toEqual(['exact'])
    expect(result.sameSite.map((e) => e.id)).toEqual(['sibling'])

    const pages = matchBrowserPasswordEntries(entries, 'https://alice.github.io')
    expect(pages.exact).toEqual([])
    expect(pages.sameSite).toEqual([])
  })
})
