import { beforeEach, describe, expect, it } from 'vitest'
import { passesBrowserExtensionEventFilter } from './browser-extension-event-filters'
import {
  MAX_COMPILED_PATTERNS,
  MAX_PATTERN_LENGTH,
  clearCompiledFilterPatterns,
  getCompiledFilterPatternCount
} from './browser-extension-filter-regex'

beforeEach(() => {
  clearCompiledFilterPatterns()
})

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

  it('applies a leading RE2 flag group', () => {
    const filter = { originAndPathMatches: '(?i)^https://example\\.com/APP/' }
    expect(passes('https://example.com/app/42', filter)).toBe(true)
    expect(passes('https://example.com/settings', filter)).toBe(false)
  })

  it('fails closed on an unparseable pattern for both urlMatches and originAndPathMatches', () => {
    expect(passes('https://example.com/', { urlMatches: '(' })).toBe(false)
    expect(passes('https://example.com/', { originAndPathMatches: '(' })).toBe(false)
  })
})

describe('passesBrowserExtensionEventFilter RE2 syntax and bounds', () => {
  it('reads RE2 syntax that a JS RegExp rejects or misreads', () => {
    const re2Anchor = { originAndPathMatches: '^https://example\\.com/app\\z' }
    expect(passes('https://example.com/app', re2Anchor)).toBe(true)
    expect(passes('https://example.com/settings', re2Anchor)).toBe(false)

    expect(passes('https://example.com/', { urlMatches: '[[:alpha:]]+\\.com' })).toBe(true)
    expect(passes('https://123.com/', { urlMatches: '^https://[[:alpha:]]+\\.com/$' })).toBe(false)
    expect(passes('https://example.com/app', { originAndPathMatches: '/[^[:space:]]+$' })).toBe(
      true
    )

    expect(passes('https://example.com/', { urlMatches: '(?P<host>example)' })).toBe(true)
    expect(passes('https://other.com/', { urlMatches: '(?P<host>example)' })).toBe(false)

    expect(passes('https://example.com/A', { originAndPathMatches: '/\\x{41}$' })).toBe(true)
    expect(passes('https://example.com/B', { originAndPathMatches: '/\\x{41}$' })).toBe(false)

    expect(passes('https://example.com/app', { urlMatches: '^https://\\pL+\\.com/' })).toBe(true)
    expect(passes('https://123.com/app', { urlMatches: '^https://\\pL+\\.com/' })).toBe(false)

    expect(passes('https://example.com/a.b', { urlMatches: '/\\Qa.b\\E$' })).toBe(true)
    expect(passes('https://example.com/axb', { urlMatches: '/\\Qa.b\\E$' })).toBe(false)

    expect(passes('https://example.com/APP', { urlMatches: 'example\\.com/(?i:app)$' })).toBe(true)
    expect(passes('https://EXAMPLE.com/app', { urlMatches: 'example\\.com/(?i:app)$' })).toBe(false)
    expect(passes('https://example.com/app', { originAndPathMatches: '(?m)\\Ahttps' })).toBe(true)
  })

  it('never matches a pattern RE2 rejects, for both conditions', () => {
    const rejected = [
      '(a)\\1',
      '(?=https)https',
      '(?<!x)https',
      'a**',
      'a*+',
      '\\Z',
      '\\C',
      '\\E',
      'a)'
    ]
    rejected.push('a{1001}', 'a'.repeat(MAX_PATTERN_LENGTH + 1))
    for (const pattern of rejected) {
      expect(passes('https://example.com/aa', { urlMatches: `${pattern}|https` })).toBe(false)
      expect(passes('https://example.com/aa', { originAndPathMatches: `${pattern}|https` })).toBe(
        false
      )
    }
  })

  it('bounds compile work on nested repeats of empty groups and folds negated POSIX classes', () => {
    expect(
      passes('https://example.com/', { urlMatches: '(?:(?:(?:(?:){1000}){1000}){1000}){1000}' })
    ).toBe(true)
    expect(passes('https://example.com/a', { urlMatches: '(?i)/[[:^lower:]]$' })).toBe(false)
    expect(passes('https://example.com/1', { urlMatches: '(?i)/[[:^lower:]]$' })).toBe(true)
  })

  it('matches without backtracking, so nested and adjacent repeats stay linear', () => {
    // Each of these takes a JS RegExp longer than the test timeout on this input.
    const hostile = `https://example.com/${'a'.repeat(5000)}`
    expect(passes(hostile, { originAndPathMatches: '(a+)+!$' })).toBe(false)
    expect(passes(hostile, { urlMatches: '(a|aa)+!$' })).toBe(false)
    expect(passes(hostile, { urlMatches: 'a*a*a*a*a*a*b$' })).toBe(false)
    expect(passes(hostile, { originAndPathMatches: '(.*a){20}!' })).toBe(false)
    expect(passes(`${hostile}!`, { urlMatches: '(a+)+!$' })).toBe(true)
    expect(passes(`${hostile}!`, { urlMatches: '.*.*.*.*.*!' })).toBe(true)

    const subdomains = { urlMatches: '^https://([a-z0-9-]+\\.)*example\\.com/(a|b)+$' }
    expect(passes('https://www.cdn.example.com/abba', subdomains)).toBe(true)
    expect(passes('https://example.com.evil.test/abba', subdomains)).toBe(false)
    expect(passes('https://example.com/watch/42/', { urlMatches: '.*example.*watch.*42.*' })).toBe(
      true
    )
  })

  it('bounds the compiled pattern cache with LRU eviction', () => {
    const total = MAX_COMPILED_PATTERNS + 64
    for (let i = 0; i < total; i++) {
      passes(`https://example.com/${i}`, { originAndPathMatches: `^https://example\\.com/${i}$` })
    }
    expect(getCompiledFilterPatternCount()).toBe(MAX_COMPILED_PATTERNS)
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
