import { describe, expect, it } from 'vitest'
import { buildCmdJBrowserNavigationAction } from '@/components/cmd-j/browser-navigation-action'
import { getWorkspaceFilePreviewPlan } from '@/lib/browser/documents/file-preview'
import { useAppStore } from '@/store'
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

  it('passes #fragment through to the local browser-tab preview plan', () => {
    const state = useAppStore.getState()
    expect(
      getWorkspaceFilePreviewPlan(state, 'local-wt', '/tmp/example.pdf', true, undefined, '#page=2')
    ).toEqual({
      status: 'browser-tab',
      url: 'file:///tmp/example.pdf#page=2',
      title: 'example.pdf'
    })
    expect(
      getWorkspaceFilePreviewPlan(state, 'local-wt', '/tmp/a#b.pdf', true, undefined, '#page=2')
    ).toEqual({
      status: 'browser-tab',
      url: 'file:///tmp/a%23b.pdf#page=2',
      title: 'a#b.pdf'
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

  it('keeps http(s) URLs and bare absolute paths unchanged', () => {
    expect(classifyTabEntryQuery('https://example.com/docs', EMPTY_FILES)).toEqual({
      kind: 'explicit-url',
      url: 'https://example.com/docs'
    })
    expect(classifyTabEntryQuery('http://localhost:3000/app', EMPTY_FILES)).toEqual({
      kind: 'explicit-url',
      url: 'http://localhost:3000/app'
    })
    expect(
      classifyTabEntryQuery('/tmp/example.pdf', EMPTY_FILES, {
        allowAbsolutePaths: true,
        localPlatform: 'posix'
      })
    ).toEqual({
      kind: 'absolute-file',
      filePath: '/tmp/example.pdf'
    })
    expect(
      classifyTabEntryQuery('/tmp/example.pdf', EMPTY_FILES, {
        allowAbsolutePaths: false,
        localPlatform: 'posix'
      })
    ).toEqual({
      kind: 'blocked',
      message: 'Absolute paths require a local workspace.'
    })
    expect(
      classifyTabEntryQuery('C:\\Users\\example\\report.pdf', EMPTY_FILES, {
        allowAbsolutePaths: true,
        localPlatform: 'windows'
      })
    ).toEqual({
      kind: 'absolute-file',
      filePath: 'C:/Users/example/report.pdf'
    })
  })

  it('shares local file:// classification with Cmd+J browser navigation', () => {
    expect(buildCmdJBrowserNavigationAction('file:///tmp/my%20report.pdf#page=2')).not.toBeNull()
    expect(buildCmdJBrowserNavigationAction('file:///C:/Users/example/report.pdf')).not.toBeNull()
    expect(buildCmdJBrowserNavigationAction('file://C:/Users/example/page.html')).not.toBeNull()

    expect(buildCmdJBrowserNavigationAction('file://example.com/tmp/example.pdf')).toBeNull()
    expect(buildCmdJBrowserNavigationAction('file:///tmp/a%2fb.pdf')).toBeNull()
    expect(buildCmdJBrowserNavigationAction('file:///tmp/a%00b.pdf')).toBeNull()
    expect(buildCmdJBrowserNavigationAction('file:///tmp/example.pdf?page=2')).toBeNull()
    expect(buildCmdJBrowserNavigationAction('file:///tmp/example.pdf#%0a')).toBeNull()
    expect(buildCmdJBrowserNavigationAction('about:blank')).toBeNull()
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
  it('keeps local dev URL first while offering create-file for paths under .local and .localhost folders', () => {
    const localOptions = getTabEntryOptions('site.local/new.ts', EMPTY_FILES)
    expect(localOptions.map((option) => option.classification)).toEqual([
      { kind: 'host-url', url: 'http://site.local/new.ts' },
      { kind: 'new-file', relativePath: 'site.local/new.ts' }
    ])
    expect(classifyTabEntryQuery('site.local/new.ts', EMPTY_FILES)).toEqual({
      kind: 'host-url',
      url: 'http://site.local/new.ts'
    })

    const localhostOptions = getTabEntryOptions('app.localhost/new.ts', EMPTY_FILES)
    expect(localhostOptions.map((option) => option.classification)).toEqual([
      { kind: 'host-url', url: 'http://app.localhost/new.ts' },
      { kind: 'new-file', relativePath: 'app.localhost/new.ts' }
    ])

    const nestedOptions = getTabEntryOptions('sub.site.local/dir/new.ts', EMPTY_FILES)
    expect(nestedOptions.map((option) => option.classification)).toEqual([
      { kind: 'host-url', url: 'http://sub.site.local/dir/new.ts' },
      { kind: 'new-file', relativePath: 'sub.site.local/dir/new.ts' }
    ])

    // Fuzzy matches inside site.local/ must not evict the create-file option under the default 4-row cap.
    const crowdedFiles: RuntimeFileListState = {
      files: [
        'site.local/new-a.ts',
        'site.local/new-b.ts',
        'site.local/new-c.ts',
        'site.local/new-d.ts'
      ],
      loading: false,
      loadError: null
    }
    const crowdedOptions = getTabEntryOptions('site.local/new.ts', crowdedFiles)
    expect(crowdedOptions[0]?.classification).toEqual({
      kind: 'host-url',
      url: 'http://site.local/new.ts'
    })
    expect(crowdedOptions[1]?.classification).toEqual({
      kind: 'new-file',
      relativePath: 'site.local/new.ts'
    })

    // Exact existing files still win over the URL and do not offer create-file.
    const existingFiles: RuntimeFileListState = {
      files: ['site.local/existing.ts'],
      loading: false,
      loadError: null
    }
    expect(
      getTabEntryOptions('site.local/existing.ts', existingFiles).map((o) => o.classification)
    ).toEqual([
      { kind: 'existing-file', matchKind: 'exact-path', relativePath: 'site.local/existing.ts' },
      { kind: 'host-url', url: 'http://site.local/existing.ts' }
    ])

    // Windows backslashes normalize to a workspace-relative path and stay on the file path.
    expect(
      getTabEntryOptions('site.local\\new.ts', EMPTY_FILES).map((o) => o.classification)
    ).toEqual([
      { kind: 'new-file', relativePath: 'site.local/new.ts' },
      { kind: 'search', engine: 'google', query: 'site.local\\new.ts' }
    ])
  })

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
