import { describe, expect, it, vi } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../shared/workspace-layout/layout-owner-switch'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import { withOpenedServeBrowserTab } from './serve-browser-tab-layout'
import { ServeBrowserTabs } from './serve-browser-tabs'

const WT = 'repo-1::/work/one'
const PAGE = { worktreeId: WT, pageId: 'page-1', url: 'https://example.test/', title: 'Example' }

function savedSession(): WorkspaceSessionState {
  const empty: WorkspaceSessionState = {
    activeRepoId: null,
    activeWorktreeId: null,
    activeTabId: null,
    tabsByWorktree: {},
    terminalLayoutsByTabId: {}
  }
  const seeded = withOpenedServeBrowserTab(LOCAL_EXECUTION_HOST_ID, empty, PAGE)
  if (!seeded) {
    throw new Error('failed to seed saved browser tab')
  }
  return seeded
}

function makeServeBrowserTabs(withBackend: boolean) {
  let session = savedSession()
  const save = vi.fn((_worktreeId: string, next: WorkspaceSessionState) => {
    session = next
  })
  const backend = withBackend
    ? {
        createTab: async ({ browserPageId }: { browserPageId?: string }) => ({
          browserPageId: browserPageId ?? ''
        }),
        closeTab: async () => {},
        setTabProfile: async () => {},
        ownsTab: () => true
      }
    : null
  const serveBrowserTabs = new ServeBrowserTabs({
    backend: () => backend,
    windowless: () => true,
    livePageIds: () => new Set(),
    savedWorktreeIds: () => [WT],
    session: () => session,
    hostId: () => LOCAL_EXECUTION_HOST_ID,
    save
  })
  return {
    serveBrowserTabs,
    save,
    savedTabIds: () => (session.browserTabsByWorktree?.[WT] ?? []).map((tab) => tab.id)
  }
}

describe.skipIf(ORCA_LAYOUT_OWNER_IS_MAIN)('ServeBrowserTabs.write with switch off', () => {
  it('does not save or close layout when windowless without an offscreen backend', () => {
    const host = makeServeBrowserTabs(false)

    expect(host.serveBrowserTabs.closed(WT, PAGE.pageId)).toBe(false)
    host.serveBrowserTabs.navigated({ ...PAGE, url: 'https://changed.test/' })
    expect(host.save).not.toHaveBeenCalled()
    expect(host.savedTabIds()).toEqual([PAGE.pageId])
  })

  it('saves closed tabs when an offscreen backend is active', () => {
    const host = makeServeBrowserTabs(true)

    expect(host.serveBrowserTabs.closed(WT, PAGE.pageId)).toBe(true)
    expect(host.save).toHaveBeenCalledTimes(1)
    expect(host.savedTabIds()).toEqual([])
  })
})
