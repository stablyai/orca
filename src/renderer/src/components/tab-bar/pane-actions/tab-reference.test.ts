import { describe, expect, it } from 'vitest'
import type { BrowserPage } from '../../../../../shared/browser/workspaces/browser-workspace-types'
import { formatTabReference, resolveBrowserTabReferencePageId } from './tab-reference'

function makePage(overrides: Partial<BrowserPage> & { id: string }): BrowserPage {
  return {
    workspaceId: 'ws-1',
    worktreeId: 'wt-1',
    url: 'https://example.com/',
    title: 'Example',
    loading: false,
    faviconUrl: null,
    canGoBack: false,
    canGoForward: false,
    loadError: null,
    createdAt: 1,
    ...overrides
  }
}

describe('formatTabReference', () => {
  it('keeps the orcaTabId line first so earlier references read the same', () => {
    expect(formatTabReference({ unifiedTabId: 'tab-1', kind: 'terminal' }).split('\n')[0]).toBe(
      'orcaTabId: tab-1'
    )
  })

  it('adds the page id for a browser tab and omits it when unknown', () => {
    expect(
      formatTabReference({ unifiedTabId: 'tab-1', kind: 'browser', browserPageId: 'page-9' })
    ).toBe('orcaTabId: tab-1\ntabKind: browser\nbrowserPageId: page-9')
    expect(
      formatTabReference({ unifiedTabId: 'tab-1', kind: 'browser', browserPageId: null })
    ).toBe('orcaTabId: tab-1\ntabKind: browser')
  })

  it('adds the file path for an editor tab and omits it for virtual tabs', () => {
    expect(
      formatTabReference({ unifiedTabId: 'tab-2', kind: 'editor', filePath: '/repo/src/a.ts' })
    ).toBe('orcaTabId: tab-2\ntabKind: editor\nfilePath: /repo/src/a.ts')
    expect(formatTabReference({ unifiedTabId: 'tab-2', kind: 'editor', filePath: null })).toBe(
      'orcaTabId: tab-2\ntabKind: editor'
    )
  })

  it('adds orcaSessionId for a chat tab and ignores fields for other tab kinds', () => {
    expect(
      formatTabReference({
        unifiedTabId: 'agent-chat-tab-v1-1',
        kind: 'chat',
        orcaSessionId: 'sess-42',
        terminalTabId: 'term-entity-1',
        browserPageId: 'page-9',
        filePath: '/repo/a.ts'
      })
    ).toBe('orcaTabId: agent-chat-tab-v1-1\ntabKind: chat\norcaSessionId: sess-42')
  })

  it('adds terminalTabId only when a terminal entity id differs from unifiedTabId', () => {
    expect(
      formatTabReference({
        unifiedTabId: 'unified-1',
        kind: 'terminal',
        terminalTabId: 'entity-1'
      })
    ).toBe('orcaTabId: unified-1\ntabKind: terminal\nterminalTabId: entity-1')
    expect(
      formatTabReference({
        unifiedTabId: 'same-1',
        kind: 'terminal',
        terminalTabId: 'same-1'
      })
    ).toBe('orcaTabId: same-1\ntabKind: terminal')
  })
})

describe('resolveBrowserTabReferencePageId', () => {
  it('prefers the remote page id for paired-server browser tabs', () => {
    const page = makePage({ id: 'local-page-1', remoteBrowserPageId: 'persisted-remote-1' })
    expect(
      resolveBrowserTabReferencePageId(
        { id: 'ws-1', activePageId: 'local-page-1' },
        { 'ws-1': [page] },
        { 'local-page-1': { remotePageId: 'live-remote-1' } }
      )
    ).toBe('live-remote-1')
    expect(
      resolveBrowserTabReferencePageId(
        { id: 'ws-1', activePageId: 'local-page-1' },
        { 'ws-1': [page] },
        {}
      )
    ).toBe('persisted-remote-1')
  })

  it('falls back to the first workspace page or persisted pageIds when activePageId is absent', () => {
    const page = makePage({ id: 'page-first' })
    expect(
      resolveBrowserTabReferencePageId(
        { id: 'ws-1', activePageId: null, pageIds: ['page-persisted'] },
        { 'ws-1': [page] },
        {}
      )
    ).toBe('page-first')
    expect(
      resolveBrowserTabReferencePageId(
        { id: 'ws-1', activePageId: null, pageIds: ['page-persisted'] },
        {},
        {}
      )
    ).toBe('page-persisted')
  })
})
