import { expect, it, vi } from 'vitest'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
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

  override getWorkspaceSessionForWorktree() {
    return this.session
  }

  override setWorkspaceSessionForWorktree(list: string, session: WorkspaceSessionState) {
    this.session = session
    this.writes.push(list)
  }

  protected override notifyMobileSessionTabsChangedNow(list: string) {
    this.notices.push(list)
  }

  queueStatus() {
    this.scheduleMobileSessionTabsChanged('dashboards')
  }
}

it.each(['status', 'metadata'])(
  'saves the latest dashboard burst once when %s is queued first',
  (first) => {
    vi.useFakeTimers()
    try {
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
        runtime.notifyBrowserPageList({ workspaceId: 'dashboards' }, 'metadata')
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
