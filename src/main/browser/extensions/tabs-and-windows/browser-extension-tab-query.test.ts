/// <reference types="chrome" />
import { describe, expect, it } from 'vitest'
import {
  matchesOrcaTabQuery,
  parseTabQueryUrlPatterns,
  type OrcaTabQueryContext
} from './browser-extension-tab-query'

const CONTEXT: OrcaTabQueryContext = {
  callerWindowId: 1,
  lastFocusedWindowId: 1,
  windowTypeById: new Map([[1, 'normal']])
}

function makeTab(overrides: Partial<chrome.tabs.Tab> = {}): chrome.tabs.Tab {
  return {
    id: 1,
    index: 0,
    windowId: 1,
    active: true,
    highlighted: true,
    selected: true,
    pinned: false,
    discarded: false,
    autoDiscardable: true,
    incognito: false,
    groupId: -1,
    ...overrides
  }
}

function matchUrl(pattern: string, rawUrl: string): boolean {
  const parsed = parseTabQueryUrlPatterns(pattern)
  expect(parsed.ok).toBe(true)
  return (
    parsed.ok &&
    matchesOrcaTabQuery(makeTab({ url: rawUrl }), {}, { ...CONTEXT, urlMatchers: parsed.matchers })
  )
}

describe('parseTabQueryUrlPatterns', () => {
  it('matches SCHEME_ALL patterns including extension, chrome, data, ports, IPv6 and query literals', () => {
    expect(matchUrl('chrome-extension://abc/*', 'chrome-extension://abc/options.html#top')).toBe(
      true
    )
    expect(matchUrl('chrome-extension://abc/*', 'chrome-extension://abc')).toBe(true)
    expect(matchUrl('chrome://settings/*', 'chrome://settings/privacy')).toBe(true)
    expect(matchUrl('data:text/html,*', 'data:text/html,<h1>Hi</h1>#frag')).toBe(true)
    expect(matchUrl('https://example.com:443/*', 'https://example.com/')).toBe(true)
    expect(matchUrl('http://localhost:3000/*', 'http://localhost:3000/app')).toBe(true)
    expect(matchUrl('http://localhost:3000/*', 'http://localhost:4000/app')).toBe(false)
    expect(matchUrl('http://[0:0:0:0:0:0:0:1]:8080/*', 'http://[::1]:8080/a')).toBe(true)
    expect(matchUrl('https://bücher.de/*', 'https://xn--bcher-kva.de/shop')).toBe(true)
    expect(matchUrl('https://*.bücher.de/*', 'https://sub.xn--bcher-kva.de/shop')).toBe(true)
    expect(matchUrl('https://example.com/search?q=*', 'https://example.com/search?q=orca')).toBe(
      true
    )
    expect(matchUrl('https://example.com/search?q=*', 'https://example.com/searchXq=orca')).toBe(
      false
    )
    expect(
      matchUrl(
        `https://example.com/*${'a'.repeat(5000)}b*`,
        `https://example.com/${'a'.repeat(20000)}`
      )
    ).toBe(false)
  })

  it('matches the bare directory of a trailing /* pattern but not its siblings', () => {
    expect(matchUrl('https://ex.com/foo/*', 'https://ex.com/foo')).toBe(true)
    expect(matchUrl('https://ex.com/foo/*', 'https://ex.com/foo/bar')).toBe(true)
    expect(matchUrl('https://ex.com/foo/*', 'https://ex.com/foobar')).toBe(false)
  })

  it('matches any scheme, percent-encoded paths and trailing-dot hosts like Chromium', () => {
    expect(matchUrl('about:blank', 'about:blank')).toBe(true)
    expect(matchUrl('about:*', 'about:blank')).toBe(true)
    expect(matchUrl('blob:*', 'blob:https://example.com/a1b2')).toBe(true)
    expect(matchUrl('devtools://*/*', 'devtools://devtools/bundled/inspector.html')).toBe(true)
    expect(matchUrl('view-source:*', 'view-source:https://example.com/')).toBe(true)
    expect(matchUrl('https://example.com./*', 'https://example.com/')).toBe(true)

    const encodedUrl = `https://ja.wikipedia.org/wiki/${encodeURIComponent('日本')}`
    expect(matchUrl('https://ja.wikipedia.org/wiki/日*', encodedUrl)).toBe(true)
    expect(matchUrl('https://ja.wikipedia.org/wiki/日本/*', encodedUrl)).toBe(true)
    expect(matchUrl('https://ex.com/%E1*', 'https://ex.com/%E1')).toBe(true)
    expect(matchUrl('https://ex.com/日*', 'https://ex.com/%ED%A0%80')).toBe(false)
    expect(matchUrl('https://ex.com/a/b', 'https://ex.com/a%2Fb')).toBe(false)
    expect(matchUrl('https://ex.com/path?', 'https://ex.com/path?#top')).toBe(true)
    expect(matchUrl('https://ex.com/path', 'https://ex.com/path?')).toBe(false)
  })

  it('rejects malformed url patterns', () => {
    for (const pattern of [
      '',
      'not-a-pattern',
      'https:///nohost',
      '*://localhost:3000/*',
      'http://localhost:99999/*',
      'https://example.com?a=1/b',
      'https://user@example.com/*',
      'http://[bad]/*',
      'https://*.[::1]/*',
      'https://./*',
      'https://*../*',
      'https://256.256.256.256../*',
      'blob:https://example.com/*',
      'https://a\\b/*',
      'data:',
      'file://',
      'about://blank',
      'https:example.com/*'
    ]) {
      expect(parseTabQueryUrlPatterns(pattern)).toEqual({ ok: false, pattern })
    }
  })

  it('parses file:// patterns as valid syntax but denies all file:// tabs', () => {
    expect(matchUrl('file:///*', 'file:///etc/hosts')).toBe(false)
    expect(matchUrl('file://*', 'file:///etc/hosts')).toBe(false)
    expect(matchUrl('<all_urls>', 'file:///etc/hosts')).toBe(false)
    expect(matchUrl('<all_urls>', 'about:blank')).toBe(true)
    expect(matchUrl('<all_urls>', 'https://example.com/app')).toBe(true)
  })
})

describe('matchesOrcaTabQuery url and title filtering', () => {
  it('withholds tabs lacking url/title and leaves empty url/title filters unfiltered', () => {
    const hidden = makeTab()
    expect(matchesOrcaTabQuery(hidden, { url: '<all_urls>' }, CONTEXT)).toBe(false)
    expect(matchesOrcaTabQuery(hidden, { title: '*' }, CONTEXT)).toBe(false)
    expect(matchesOrcaTabQuery(hidden, { url: [] }, CONTEXT)).toBe(true)
    expect(matchesOrcaTabQuery(hidden, { title: '' }, CONTEXT)).toBe(true)

    const visible = makeTab({ url: 'https://github.com/stablyai/orca', title: 'Orca - GitHub' })
    expect(
      matchesOrcaTabQuery(
        visible,
        { url: ['https://gitlab.com/*', 'https://github.com/*'], title: '*GitHub' },
        CONTEXT
      )
    ).toBe(true)
    expect(matchesOrcaTabQuery(visible, { title: 'Orca - ?' }, CONTEXT)).toBe(false)
  })
})
