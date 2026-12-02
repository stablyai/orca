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
