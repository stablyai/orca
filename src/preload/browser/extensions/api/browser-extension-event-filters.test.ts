import { describe, expect, it } from 'vitest'
import { passesBrowserExtensionEventFilter } from './browser-extension-event-filters'

function passes(url: string, filter: Record<string, string>): boolean {
  return passesBrowserExtensionEventFilter('webNavigation', [{ url }], { url: [filter] })
}

describe('passesBrowserExtensionEventFilter host conditions', () => {
  it('matches a leading-dot hostSuffix on the bare domain but not mid-label', () => {
    expect(passes('https://example.com/', { hostSuffix: '.example.com' })).toBe(true)
    expect(passes('https://badexample.com/', { hostSuffix: '.example.com' })).toBe(false)
  })

  it('compares hosts with the leading and trailing dots Chrome canonicalizes', () => {
    expect(passes('https://www.example.com/', { hostPrefix: '.www' })).toBe(true)
    expect(passes('https://www.example.com./', { hostEquals: 'www.example.com' })).toBe(true)
    expect(passes('https://www.example.com/', { hostSuffix: 'example.com.' })).toBe(true)
  })
})

describe('passesBrowserExtensionEventFilter query conditions', () => {
  const url = 'https://www.google.com/webhp?sourceid=chrome-instant&ie=UTF-8&ion=1'

  it('ignores a leading ? in queryPrefix and queryEquals', () => {
    expect(passes(url, { queryPrefix: '?sourceid' })).toBe(true)
    expect(passes(url, { queryPrefix: '?ie' })).toBe(false)
    expect(passes(url, { queryEquals: '?sourceid=chrome-instant&ie=UTF-8&ion=1' })).toBe(true)
    expect(passes(url, { queryEquals: '?sourceid=chrome-instant&ie=UTF-8&ion=' })).toBe(false)
  })

  it('reads a leading ? in querySuffix as the whole query and in queryContains as its start', () => {
    expect(passes(url, { querySuffix: '?sourceid=chrome-instant&ie=UTF-8&ion=1' })).toBe(true)
    expect(passes(url, { querySuffix: '?ie=UTF-8&ion=1' })).toBe(false)
    expect(passes(url, { queryContains: '?sourceid=chrome' })).toBe(true)
    expect(passes(url, { queryContains: '?ie=UTF-8' })).toBe(false)
  })

  it('requires a query for ? patterns, accepting an empty one', () => {
    for (const key of ['queryPrefix', 'queryEquals', 'querySuffix', 'queryContains']) {
      expect(passes('https://example.com/a', { [key]: '?' })).toBe(false)
      expect(passes('https://example.com/a?', { [key]: '?' })).toBe(true)
    }
  })
})

describe('passesBrowserExtensionEventFilter regex conditions', () => {
  it('matches originAndPathMatches against the URL without credentials, query and fragment', () => {
    const filter = { originAndPathMatches: '^https://example\\.com/app/[0-9]+$' }
    expect(passes('https://user:pw@example.com/app/42?tab=files#top', filter)).toBe(true)
    expect(passes('https://example.com/settings', filter)).toBe(false)
    expect(passes('https://example.com:8443/app/42', filter)).toBe(false)
    expect(passes('file:///tmp/app/42', { originAndPathMatches: '^file:///tmp/' })).toBe(true)
  })

  it('applies a leading RE2 flag group as JS flags', () => {
    const filter = { originAndPathMatches: '(?i)^https://example\\.com/APP/' }
    expect(passes('https://example.com/app/42', filter)).toBe(true)
    expect(passes('https://example.com/settings', filter)).toBe(false)
  })

  it('does not throw on a pattern JS cannot compile', () => {
    expect(passes('https://example.com/', { urlMatches: '(' })).toBe(false)
    expect(passes('https://example.com/', { originAndPathMatches: '(' })).toBe(true)
  })
})

describe('passesBrowserExtensionEventFilter RE2-only syntax', () => {
  it('does not filter on a pattern JS would misread, but filters a JS-compatible one', () => {
    const re2Only = { originAndPathMatches: '^https://example\\.com/app\\z' }
    expect(passes('https://example.com/app', re2Only)).toBe(true)
    expect(passes('https://example.com/settings', re2Only)).toBe(true)
    expect(passes('https://example.com/', { urlMatches: '[[:alpha:]]+\\.com' })).toBe(true)
    expect(passes('https://example.com/', { urlMatches: '(?P<host>example)' })).toBe(true)
    expect(passes('https://example.com/app', { originAndPathMatches: '/[^[:space:]]+$' })).toBe(
      true
    )
    expect(passes('https://example.com/A', { originAndPathMatches: '/\\x{41}$' })).toBe(true)

    const compatible = { originAndPathMatches: '^https://example\\.com/app$' }
    expect(passes('https://example.com/app', compatible)).toBe(true)
    expect(passes('https://example.com/settings', compatible)).toBe(false)
  })

  it('still compiles an escaped backslash before an RE2 escape letter', () => {
    const filter = { urlMatches: 'a\\\\z' }
    expect(passes('https://example.com/a\\z', filter)).toBe(true)
    expect(passes('https://example.com/b', filter)).toBe(false)
  })
})

describe('passesBrowserExtensionEventFilter webRequest filters', () => {
  const request = { url: 'https://example.com/app.js', type: 'script', tabId: 7, windowId: 3 }

  it('reads a tabId or windowId of -1 as no filter, like Chrome', () => {
    for (const filter of [
      { urls: ['<all_urls>'], tabId: -1 },
      { urls: ['<all_urls>'], windowId: -1 }
    ]) {
      expect(passesBrowserExtensionEventFilter('webRequest', [request], filter)).toBe(true)
    }
  })

  it('still filters by a real tabId or windowId', () => {
    for (const filter of [
      { urls: ['<all_urls>'], tabId: 8 },
      { urls: ['<all_urls>'], windowId: 4 }
    ]) {
      expect(passesBrowserExtensionEventFilter('webRequest', [request], filter)).toBe(false)
    }
  })
})
