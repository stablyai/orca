import { describe, expect, it } from 'vitest'
import { getDefaultWorkspaceSession } from '../../../../../shared/orca-profiles/constants'
import { buildPersistedBrowserPagesByWorkspace } from './workspace-session-browser-tabs'
import { fetchWorkspaceSessionWithRuntimeHostOwners } from './workspace-session-host-hydration'
import type { BrowserPage } from '../../../../../shared/browser/workspaces/browser-workspace-types'

const savedPage: BrowserPage = {
  id: 'p1',
  workspaceId: 'w1',
  worktreeId: 'wt',
  url: 'https://example.com/',
  title: '',
  loading: false,
  faviconUrl: null,
  canGoBack: false,
  canGoForward: false,
  loadError: null,
  createdAt: 0,
  browserRuntimeEnvironmentId: 'env-1',
  remoteBrowserPageId: 'p1',
  remoteBrowserPageClientHosted: true,
  remoteBrowserPagePlacedHere: true
}

describe('buildPersistedBrowserPagesByWorkspace', () => {
  it('saves placed-here only while the live handle still carries it', () => {
    const save = (placedHere: boolean) =>
      buildPersistedBrowserPagesByWorkspace(
        { w1: [savedPage] },
        {
          p1: {
            environmentId: 'env-1',
            remotePageId: 'p1',
            restoredClientHosted: true,
            ...(placedHere ? { placedHere: true as const } : {})
          }
        },
        {}
      )?.['w1']?.[0]?.remoteBrowserPagePlacedHere
    expect(save(true)).toBe(true)
    expect(save(false)).toBeUndefined()
  })

  it('deduplicates duplicate browser workspaces when hydrating runtime host partitions', async () => {
    const wt = 'folder:home-1'
    const hostId = 'runtime:env-1' as const
    const defaults = getDefaultWorkspaceSession()
    const hostPage: BrowserPage = { ...savedPage, id: 'p1', workspaceId: 'p1', worktreeId: wt }
    const stalePage: BrowserPage = {
      ...savedPage,
      id: 'p1',
      workspaceId: 'w-stale',
      worktreeId: wt
    }
    const runtimeSlice = {
      ...defaults,
      browserTabsByWorktree: {
        [wt]: [
          { ...stalePage, id: 'w-stale', activePageId: 'p1', pageIds: ['p1'] },
          { ...hostPage, id: 'p1', activePageId: 'p1', pageIds: ['p1'] }
        ]
      },
      browserPagesByWorkspace: {
        'w-stale': [stalePage],
        p1: [hostPage]
      },
      activeBrowserTabIdByWorktree: { [wt]: 'w-stale' },
      unifiedTabs: {
        [wt]: [
          {
            id: 'tab-stale',
            entityId: 'w-stale',
            groupId: 'g1',
            worktreeId: wt,
            contentType: 'browser' as const,
            label: 'Example',
            customLabel: null,
            color: null,
            sortOrder: 0,
            createdAt: 0
          },
          {
            id: 'p1',
            entityId: 'p1',
            groupId: 'g1',
            worktreeId: wt,
            contentType: 'browser' as const,
            label: 'Example',
            customLabel: null,
            color: null,
            sortOrder: 1,
            createdAt: 1
          }
        ]
      },
      tabGroups: {
        [wt]: [
          { id: 'g1', worktreeId: wt, activeTabId: 'tab-stale', tabOrder: ['tab-stale', 'p1'] }
        ]
      }
    }

    const result = await fetchWorkspaceSessionWithRuntimeHostOwners(
      { get: async (id) => (id === hostId ? runtimeSlice : defaults) },
      [],
      [hostId]
    )

    expect(result.session.browserTabsByWorktree?.[wt]?.map((ws) => ws.id)).toEqual(['p1'])
    expect(result.session.activeBrowserTabIdByWorktree?.[wt]).toBe('p1')
    expect(result.session.tabGroups?.[wt]?.[0]).toMatchObject({
      activeTabId: 'p1',
      tabOrder: ['p1']
    })
  })
})
