import { describe, expect, it, vi } from 'vitest'
import { buildCmdJBrowserNavigationAction } from '@/components/cmd-j/browser-navigation-action'
import type { CmdJQuickActionContext } from '@/components/cmd-j/quick-action-context'
import type { RuntimeFileListState } from '../../file-actions/quick-open/quick-open-file-list'
import { classifyTabEntryQuery } from './tab-create-entry-classifier'

const EMPTY_FILES: RuntimeFileListState = {
  files: [],
  loading: false,
  loadError: null
}

describe('tab create entry file:// classification', () => {
  it('classifies local file:// links across extensions, folders, and Windows drive paths', () => {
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
    expect(classifyTabEntryQuery('file:///C:/Users/example/docs/', EMPTY_FILES)).toEqual({
      kind: 'file-url',
      filePath: 'C:/Users/example/docs/'
    })
  })

  it('rejects non-local, malformed, and unsafe file:// links plus unsupported schemes', () => {
    const rejected = [
      'file://',
      'file:/tmp/example.pdf',
      'file://example.com/tmp/example.pdf',
      'file://localhost/tmp/example.pdf',
      'file:////server/share/example.pdf',
      'file:///tmp/a%2fb.pdf',
      'file:///tmp/a%5cb.pdf',
      'file:///tmp/a\nb.pdf',
      'file:///tmp/a%00b.pdf',
      'file:///tmp/example.pdf?page=2',
      'file:///tmp/example.pdf#page=2',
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

  it('shares local file:// classification with Cmd+J browser navigation', async () => {
    const noop = () => {}
    const noopAsync = async () => {}
    const openBrowserUrl = vi.fn(async () => {})
    const context: CmdJQuickActionContext = {
      activeView: 'terminal',
      activeWorktreeId: 'repo::/tmp/workspace',
      activeWorktree: null,
      isLoading: false,
      sshStatus: null,
      runtimeMode: 'local-desktop',
      managedBrowserCreationEnabled: true,
      activeGroupId: 'group-1',
      openNewBrowserTab: noopAsync,
      openBrowserUrl,
      openNewMarkdownFile: noopAsync,
      openNewTerminalTab: noopAsync,
      openCreateWorkspace: noop,
      deleteActiveWorkspace: noop,
      openAddQuickCommand: noop
    }

    const posixAction = buildCmdJBrowserNavigationAction('file:///tmp/my%20report.pdf')
    expect(posixAction).not.toBeNull()
    await posixAction?.run(context)
    expect(openBrowserUrl).toHaveBeenLastCalledWith('group-1', 'file:///tmp/my%20report.pdf')

    const windowsAction = buildCmdJBrowserNavigationAction('file:///C:/Users/example/report.pdf')
    expect(windowsAction).not.toBeNull()
    await windowsAction?.run(context)
    expect(openBrowserUrl).toHaveBeenLastCalledWith(
      'group-1',
      'file:///C:/Users/example/report.pdf'
    )

    expect(buildCmdJBrowserNavigationAction('file://example.com/tmp/example.pdf')).toBeNull()
    expect(buildCmdJBrowserNavigationAction('file:///tmp/a%2fb.pdf')).toBeNull()
    expect(buildCmdJBrowserNavigationAction('file:///tmp/a%00b.pdf')).toBeNull()
    expect(buildCmdJBrowserNavigationAction('about:blank')).toBeNull()
  })
})
