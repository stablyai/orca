import { describe, expect, it, vi } from 'vitest'
import { buildCmdJBrowserNavigationAction } from '@/components/cmd-j/browser-navigation-action'
import { getWorkspaceFilePreviewPlan } from '@/lib/browser/documents/file-preview'
import { useAppStore } from '@/store'
import { htmlFilePathFromUrl } from '../../../../../shared/file-links/html-file-url'
import { normalizeBrowserNavigationUrl } from '../../../../../shared/browser/navigation/browser-url'
import type { RuntimeFileListState } from '../../file-actions/quick-open/quick-open-file-list'
import { classifyTabEntryQuery } from './tab-create-entry-classifier'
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

describe('tab create entry local dev hosts', () => {
  it('opens a .localhost or .local host with a path at the address the address bar opens', async () => {
    await ensureListedDomainParserLoaded()
    for (const input of ['my-app.localhost:3000/dashboard', 'raspberrypi.local/admin']) {
      const addressBar = new URL(normalizeBrowserNavigationUrl(input, 'google')!)
      const entry = classifyTabEntryQuery(input, EMPTY_FILES)
      // Host and path only: which scheme these hosts get is a separate rule.
      const url = entry.kind === 'host-url' ? new URL(entry.url) : null
      expect({ kind: entry.kind, address: url && url.host + url.pathname }, input).toEqual({
        kind: 'host-url',
        address: addressBar.host + addressBar.pathname
      })
    }
  })

  it('opens a .localhost or .local host with a path before the suffix parser loads', async () => {
    vi.resetModules()
    const urls = await import('./tab-create-entry-url-classification')
    const { classifyTabEntryQuery: classify } = await import('./tab-create-entry-classifier')
    expect(urls.isListedDomainParserLoaded()).toBe(false)
    for (const input of ['my-app.localhost:3000/dashboard', 'raspberrypi.local/admin']) {
      expect(urls.getHostClassificationReadiness(input), input).toBe('ready')
      expect(classify(input, EMPTY_FILES).kind, input).toBe('host-url')
    }
  })
})
