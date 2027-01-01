import { expect, it } from 'vitest'
import { buildMirroredBrowserTabs } from './tab-projection/mirrored-browser-tabs'
import { makeSnapshot, makeState, WT } from './testing/web-session-tabs-sync.test-fixture'
import { buildBrowserSessionData } from '../../lib/workspace/persistence/workspace-session-browser-tabs'
import type { BrowserPage } from '#shared/browser/workspaces/browser-workspace-types'
import {
  buildBrowserPage,
  buildWorkspaceFromPage
} from '@/store/slices/browser/pages/browser-page-records'

it('keeps the local document forward entry until remote history advances', () => {
  const project = (previous: BrowserPage, canGoBack: boolean) => {
    const snapshot = makeSnapshot([
      {
        type: 'browser',
        id: 'host-tab',
        browserWorkspaceId: 'workspace',
        browserPageId: 'page',
        title: 'Report',
        url: 'https://example.com/?view=list',
        loading: false,
        canGoBack,
        canGoForward: false,
        isActive: true
      }
    ])
    const state = makeState({
      browserTabsByWorktree: {
        [WT]: [buildWorkspaceFromPage('workspace', WT, previous, ['page'])]
      },
      browserPagesByWorkspace: { workspace: [previous] },
      remoteBrowserPageHandlesByPageId: { page: { environmentId: 'host', remotePageId: 'page' } }
    })
    return buildMirroredBrowserTabs(snapshot, 'host', state, new Map(), 'group', 0, 1)[0].page
  }
  const back: BrowserPage = {
    ...buildBrowserPage('workspace', WT, 'https://example.com/', 'Report', 'host', 'page'),
    convertedTo: {
      kind: 'workspace-doc',
      docLocation: { kind: 'workspace-doc', worktreeId: WT, filePath: '/docs/report.html' }
    }
  }
  const replaced = project(back, false)
  expect(replaced).toMatchObject({
    url: 'https://example.com/?view=list',
    convertedTo: back.convertedTo
  })
  expect(project(replaced, true).convertedTo).toBeUndefined()
})

it('redacts old-host browser metadata without adopting its bearer as local navigation authority', () => {
  const raw = 'https://kagi.com/search?q=one&token=test-only'
  const snapshot = makeSnapshot([
    {
      type: 'browser',
      id: 'host-tab',
      browserWorkspaceId: 'host-browser',
      browserPageId: 'host-page',
      title: raw,
      url: raw,
      faviconUrl: raw,
      loading: false,
      canGoBack: false,
      canGoForward: false,
      isActive: true,
      loadError: { code: -20, description: 'ERR_BLOCKED_BY_CLIENT', validatedUrl: raw }
    }
  ])
  const [mirrored] = buildMirroredBrowserTabs(
    snapshot,
    'remote-host',
    makeState(),
    new Map(),
    'host-group',
    0,
    1
  )
  expect(mirrored.page).toMatchObject({
    id: 'host-page',
    browserRuntimeEnvironmentId: 'remote-host',
    url: 'https://kagi.com/search?q=one',
    title: 'https://kagi.com/search?q=one',
    faviconUrl: 'https://kagi.com/search?q=one',
    loadError: { validatedUrl: 'https://kagi.com/search?q=one' }
  })
  expect(
    JSON.stringify(
      buildBrowserSessionData(
        { [WT]: [mirrored.workspace] },
        { [mirrored.workspace.id]: [mirrored.page] },
        {},
        {},
        {}
      )
    )
  ).not.toContain('test-only')
})
