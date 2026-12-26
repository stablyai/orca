import { describe, expect, it } from 'vitest'
import { htmlFilePathFromUrl } from '../../../../../shared/file-links/html-file-url'
import type { RuntimeFileListState } from '../../file-actions/quick-open/quick-open-file-list'
import { classifyTabEntryQuery, getTabEntryOptions } from './tab-create-entry-classifier'
import { ensureListedDomainParserLoaded } from './tab-create-entry-url-classification'

const EMPTY_FILES: RuntimeFileListState = {
  files: [],
  loading: false,
  loadError: null
}

describe('tab create entry file:// classification', () => {
  it('classifies local file:// links across extensions, folders, Windows drive paths, and #fragments', () => {
    expect(classifyTabEntryQuery('file:///tmp/example.pdf', EMPTY_FILES)).toEqual({
      kind: 'file-url',
      filePath: '/tmp/example.pdf'
    })
    expect(classifyTabEntryQuery('file:///tmp/example.png', EMPTY_FILES)).toEqual({
      kind: 'file-url',
      filePath: '/tmp/example.png'
    })
    expect(classifyTabEntryQuery('file:///tmp/example.txt', EMPTY_FILES)).toEqual({
      kind: 'file-url',
      filePath: '/tmp/example.txt'
    })
    expect(classifyTabEntryQuery('file:///tmp/example.html', EMPTY_FILES)).toEqual({
      kind: 'file-url',
      filePath: '/tmp/example.html'
    })
    expect(classifyTabEntryQuery('file://localhost/tmp/example.pdf#page=2', EMPTY_FILES)).toEqual({
      kind: 'file-url',
      filePath: '/tmp/example.pdf',
      hash: '#page=2'
    })
    expect(htmlFilePathFromUrl('file://localhost/tmp/example.html')).toBe('/tmp/example.html')
    expect(classifyTabEntryQuery('file:///tmp/my%20folder/', EMPTY_FILES)).toEqual({
      kind: 'file-url',
      filePath: '/tmp/my folder/'
    })
    expect(classifyTabEntryQuery('file:///C:/Users/example/report.pdf', EMPTY_FILES)).toEqual({
      kind: 'file-url',
      filePath: 'C:/Users/example/report.pdf'
    })
    expect(classifyTabEntryQuery('file://C:/Users/example/page.html', EMPTY_FILES)).toEqual({
      kind: 'file-url',
      filePath: 'C:/Users/example/page.html'
    })
    expect(htmlFilePathFromUrl('file://C:/Users/example/page.html')).toBe(
      'C:/Users/example/page.html'
    )
    expect(classifyTabEntryQuery('file:///C:/Users/example/docs/', EMPTY_FILES)).toEqual({
      kind: 'file-url',
      filePath: 'C:/Users/example/docs/'
    })
    expect(classifyTabEntryQuery('file:///tmp/example.pdf#page=2', EMPTY_FILES)).toEqual({
      kind: 'file-url',
      filePath: '/tmp/example.pdf',
      hash: '#page=2'
    })
    expect(classifyTabEntryQuery('file:///tmp/example.pdf#page=2&zoom=150', EMPTY_FILES)).toEqual({
      kind: 'file-url',
      filePath: '/tmp/example.pdf',
      hash: '#page=2&zoom=150'
    })
    expect(classifyTabEntryQuery('file:///tmp/a%23b.pdf#page=2', EMPTY_FILES)).toEqual({
      kind: 'file-url',
      filePath: '/tmp/a#b.pdf',
      hash: '#page=2'
    })
    expect(
      classifyTabEntryQuery('file:///C:/Users/example/report.pdf#page=3', EMPTY_FILES)
    ).toEqual({
      kind: 'file-url',
      filePath: 'C:/Users/example/report.pdf',
      hash: '#page=3'
    })
    expect(classifyTabEntryQuery('file:///tmp/example.pdf#', EMPTY_FILES)).toEqual({
      kind: 'file-url',
      filePath: '/tmp/example.pdf'
    })
  })

  it('rejects non-local, malformed, query-bearing, and unsafe file:// links plus unsupported schemes', () => {
    const rejected = [
      'file://',
      'file://#page=2',
      'file:/tmp/example.pdf',
      'file://example.com/tmp/example.pdf',
      'file:////server/share/example.pdf',
      'file:///tmp/a%2fb.pdf',
      'file:///tmp/a%5cb.pdf',
      'file:///tmp/a\nb.pdf',
      'file:///tmp/a%00b.pdf',
      'file:///tmp/example.pdf#a\nb',
      'file:///tmp/example.pdf#%0a',
      'file:///tmp/example.pdf#%00',
      'file:///tmp/example.pdf?page=2',
      'file:///tmp/example.pdf?page=2#top',
      'file:///tmp/example.pdf?',
      'about:blank',
      'data:text/plain,hello',
      'chrome://settings'
    ]
    for (const input of rejected) {
      expect(classifyTabEntryQuery(input, EMPTY_FILES), input).toEqual({
        kind: 'blocked',
        message: 'Enter an http:// or https:// URL.'
      })
    }
    expect(htmlFilePathFromUrl('file:///tmp/example.html#top')).toBeNull()
  })
})

describe('tab create entry bare dotted names', () => {
  it('treats source and text file names as files, but public and private domains as hosts', () => {
    for (const fileName of ['main.go', 'App.vue', 'notes.txt', 'next.config.mjs']) {
      expect(classifyTabEntryQuery(fileName, EMPTY_FILES).kind, fileName).toBe('new-file')
    }
    for (const host of ['bun.sh', 'docs.rs', 'wiki.corp', 'example.com']) {
      expect(classifyTabEntryQuery(host, EMPTY_FILES), host).toEqual({
        kind: 'host-url',
        url: `https://${host}/`
      })
    }
  })
})

describe('tab create entry .local / .localhost folder file creation', () => {
  it('does not offer create-file for bare local hosts, public/loopback URLs, explicit schemes, ports, queries, fragments, unsafe paths, loading/error states, or without a workspace', async () => {
    await ensureListedDomainParserLoaded()

    const urlOnlyInputs = [
      'myapp.local',
      'app.localhost',
      'api.localhost:3000',
      'localhost/new.ts',
      '127.0.0.1/new.ts',
      'foo.com/bar.ts',
      'site.local:3000/new.ts',
      'site.local:80/new.ts',
      'site.local:443/new.ts',
      'site.local./new.ts',
      'https://site.local/new.ts',
      'http://site.local/new.ts',
      'site.local/new.ts?a=1',
      'site.local/new.ts#hash',
      'site.local/',
      'site.local/dir/',
      'site.local/../secret.ts',
      'site.local/./new.ts',
      'site.local//new.ts',
      'site.local/~/new.ts'
    ]
    for (const input of urlOnlyInputs) {
      const kinds = getTabEntryOptions(input, EMPTY_FILES).map((o) => o.classification.kind)
      expect(kinds, input).not.toContain('new-file')
    }

    expect(
      getTabEntryOptions('site.local/new.ts', {
        files: [],
        loading: true,
        loadError: null
      }).map((o) => o.classification.kind)
    ).not.toContain('new-file')

    expect(
      getTabEntryOptions('site.local/new.ts', {
        files: [],
        loading: false,
        loadError: 'failed'
      }).map((o) => o.classification.kind)
    ).not.toContain('new-file')

    expect(
      getTabEntryOptions('site.local/new.ts', EMPTY_FILES, 4, { hasWorkspace: false }).map(
        (o) => o.classification
      )
    ).toEqual([{ kind: 'host-url', url: 'http://site.local/new.ts' }])

    expect(
      getTabEntryOptions('src/new.ts', EMPTY_FILES, 4, { hasWorkspace: false }).map(
        (o) => o.classification.kind
      )
    ).not.toContain('new-file')
  })
})
