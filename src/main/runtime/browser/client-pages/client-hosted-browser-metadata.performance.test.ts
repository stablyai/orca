import { expect, it, vi } from 'vitest'
import type { WorkspaceSessionState } from '#shared/workspace-session/workspace-session-state-types'
import { OrcaRuntimeService } from '../../orca-runtime'
import { getRuntimeBrowserPageRegistry } from './runtime-browser-page-registry'

class DashboardRuntime extends OrcaRuntimeService {
  writes: string[] = []
  notices: string[] = []
  session: WorkspaceSessionState = {
    activeRepoId: null,
    activeWorktreeId: null,
    activeTabId: null,
    tabsByWorktree: {},
    terminalLayoutsByTabId: {}
  }

  constructor() {
    super()
    this.parts.sessions.getWorkspaceSessionForWorktree = () => this.session
    this.parts.sessions.setWorkspaceSessionForWorktree = (list, session) => {
      this.session = session
      this.writes.push(list)
    }
  }

  protected readonly stopCollecting = this.parts.tabs.sessionTabsPublication.onPublished((lists) =>
    this.notices.push(...lists)
  )

  rows() {
    return this.parts.tabs.mobileSessionTabsByWorktree.get('dashboards')?.tabs
  }

  queueStatus() {
    this.parts.tabs.sessionTabsPublication.schedule('dashboards')
  }
}

function dashboards() {
  const runtime = new DashboardRuntime()
  const pages = getRuntimeBrowserPageRegistry(runtime)
  const placement = {
    kind: 'client' as const,
    browserHostClientId: 'desktop',
    browserHostGeneration: 1,
    pageHostGeneration: 1
  }
  for (const id of ['a', 'b', 'other']) {
    pages.publishClientPage({
      browserPageId: id,
      workspaceId: id === 'other' ? id : 'dashboards',
      browserProfileId: 'default',
      executionHostKey: 'paired',
      pairedDeviceId: 'desktop',
      placement,
      url: 'about:blank',
      loading: false,
      active: false
    })
  }
  return { runtime, pages, placement }
}

it.each(['status', 'metadata'])(
  'saves the latest dashboard burst once when %s is queued first',
  (first) => {
    vi.useFakeTimers()
    try {
      const { runtime, pages, placement } = dashboards()
      const lists = vi.spyOn(pages, 'everyPage')
      if (first === 'status') {
        runtime.queueStatus()
        vi.advanceTimersByTime(40)
      }
      for (const [revision, id] of ['a', 'b', 'a'].entries()) {
        pages.updatePageMetadata(id, placement, {
          revision: revision + 1,
          url: `https://example.test/${revision}`,
          title: `Jobs ${revision}`,
          loading: false,
          canGoBack: false,
          canGoForward: false
        })
        runtime.parts.browser.notifyBrowserPageList({ workspaceId: 'dashboards' }, 'metadata')
      }
      if (first === 'metadata') {
        vi.advanceTimersByTime(40)
        runtime.queueStatus()
      }
      vi.advanceTimersByTime(300)
      expect(runtime.writes).toEqual(['dashboards'])
      expect(runtime.notices).toEqual(['dashboards'])
      expect(lists.mock.calls.every(([list]) => list === 'dashboards')).toBe(true)
      expect(
        runtime.session.clientHostedBrowserPagesByWorktree?.dashboards?.map((row) => [
          row.browserPageId,
          row.title,
          row.url
        ])
      ).toEqual([
        ['a', 'Jobs 2', 'https://example.test/2'],
        ['b', 'Jobs 1', 'https://example.test/1']
      ])
    } finally {
      vi.useRealTimers()
    }
  }
)

it('retiring a sibling keeps pending navigation state in the surviving row', () => {
  const { runtime, pages, placement } = dashboards()
  const page = pages.getPage('a')!
  runtime.parts.browser.notifyBrowserPageList(page)
  pages.updatePageMetadata('a', placement, {
    revision: 1,
    title: 'Jobs',
    url: 'https://example.test/jobs',
    loading: false,
    canGoBack: true,
    canGoForward: false
  })
  runtime.parts.browser.notifyBrowserPageList(page, 'metadata')
  pages.retirePage('b', placement)
  expect(runtime.parts.browser.retireRuntimeOwnedBrowserSessionTab('dashboards', 'b')).toBe(true)
  expect(runtime.rows()).toMatchObject([{ browserPageId: 'a', canGoBack: true }])
})

it('stages late revisions immediately after the shutdown drain', () => {
  const { runtime, pages } = dashboards()
  runtime.parts.browser.flushBrowserMetadataChanges()
  runtime.parts.browser.notifyBrowserPageList(pages.getPage('a')!, 'metadata')
  expect(runtime.writes).toEqual(['dashboards'])
})

it('recovers a transient row publication failure without another guest update', () => {
  vi.useFakeTimers()
  try {
    const { runtime, pages } = dashboards()
    vi.spyOn(runtime.parts.tabs, 'notifyMobileSessionTabsChanged').mockImplementationOnce(() => {
      throw new Error('transient failure')
    })
    runtime.parts.browser.notifyBrowserPageList(pages.getPage('a')!, 'metadata')
    vi.advanceTimersByTime(1000)
    expect(runtime.writes).toEqual(['dashboards'])
  } finally {
    vi.useRealTimers()
  }
})
