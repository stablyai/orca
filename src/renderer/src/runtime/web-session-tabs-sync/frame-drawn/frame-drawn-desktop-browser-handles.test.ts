import { afterEach, describe, expect, it, vi } from 'vitest'
import { RESTORED_BROWSER_CLIENT_HOST_ID } from '#shared/browser/client-hosting/runtime-browser-placement'
import type { RuntimeMobileSessionTabsResult } from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import { createTestStore } from '@/store/testing/app-store-test-fixture'
import type { WebSessionTabsSyncState } from '../state'
import { applyWebSessionTabsSnapshotWithContext } from '../snapshots/apply-snapshot'
import { adoptFrameDrawnClientHostedBrowserHandles } from './frame-drawn-desktop-browser-handles'

const mocks: { ownHostId: string | null; reclaimed: string[] } = vi.hoisted(() => ({
  ownHostId: 'desktop-own',
  reclaimed: []
}))

vi.mock('../../browser/client-hosting/browser-client-host-identity', () => ({
  readBrowserClientHostId: () => mocks.ownHostId
}))

vi.mock('../../browser/client-hosting/restored-client-hosted-browser-host-attach', () => ({
  reclaimBrowserClientHostForAdoptedPage: (envId: string) => {
    mocks.reclaimed.push(envId)
  }
}))

const ENV = 'env-1'
const WT = 'repo::/ws'

function makeState(
  handle?: WebSessionTabsSyncState['remoteBrowserPageHandlesByPageId'][string]
): WebSessionTabsSyncState {
  const store = createTestStore()
  store.setState({
    browserTabsByWorktree: {
      [WT]: [
        {
          id: 'tab-dev',
          worktreeId: WT,
          url: 'about:blank',
          title: 'Browser',
          loading: false,
          faviconUrl: null,
          canGoBack: false,
          canGoForward: false,
          loadError: null,
          createdAt: 1,
          activePageId: 'page-dev',
          pageIds: ['page-dev'],
          clientHost: { browserHostClientId: 'desktop-own', savedAt: 1 }
        }
      ]
    },
    browserPagesByWorkspace: {
      'tab-dev': [
        {
          id: 'page-dev',
          workspaceId: 'tab-dev',
          worktreeId: WT,
          url: 'about:blank',
          title: 'Browser',
          loading: false,
          faviconUrl: null,
          canGoBack: false,
          canGoForward: false,
          loadError: null,
          createdAt: 1,
          browserRuntimeEnvironmentId: ENV
        }
      ]
    },
    remoteBrowserPageHandlesByPageId: handle ? { 'page-dev': handle } : {}
  })
  return store.getState()
}

function makeSnapshot(
  browserHostClientId: string,
  browserHostGeneration: number,
  pageHostGeneration: number
): RuntimeMobileSessionTabsResult {
  return {
    worktree: WT,
    publicationEpoch: 'ep-1',
    snapshotVersion: browserHostGeneration + 1,
    activeGroupId: null,
    activeTabId: 'tab-dev',
    activeTabType: 'browser',
    tabs: [
      {
        id: 'tab-dev',
        type: 'browser',
        title: 'Vite Dev Server',
        url: 'http://localhost:5173',
        isActive: true,
        loading: false,
        canGoBack: false,
        canGoForward: false,
        faviconUrl: null,
        loadError: null,
        browserWorkspaceId: 'tab-dev',
        browserPageId: 'page-dev',
        placement: {
          kind: 'client',
          browserHostClientId,
          browserHostGeneration,
          pageHostGeneration
        }
      }
    ]
  }
}

describe('adoptFrameDrawnClientHostedBrowserHandles', () => {
  afterEach(() => {
    mocks.reclaimed.length = 0
    mocks.ownHostId = 'desktop-own'
  })

  it('recovers a placement-less or restored client-hosted handle, reclaims hosting, hydrates URL/title, and advances generation', () => {
    // 1. Stale placement-less handle + server restart publishing RESTORED_BROWSER_CLIENT_HOST_ID (gen 0).
    const initial = makeState({ environmentId: ENV, remotePageId: 'page-dev' })
    const firstPatch = adoptFrameDrawnClientHostedBrowserHandles(
      initial,
      makeSnapshot(RESTORED_BROWSER_CLIENT_HOST_ID, 0, 0),
      ENV,
      WT
    )
    expect(mocks.reclaimed).toEqual([ENV])
    expect(firstPatch.remoteBrowserPageHandlesByPageId?.['page-dev']).toMatchObject({
      environmentId: ENV,
      remotePageId: 'page-dev',
      placedHere: true,
      placement: {
        kind: 'client',
        browserHostClientId: RESTORED_BROWSER_CLIENT_HOST_ID,
        browserHostGeneration: 0,
        pageHostGeneration: 0
      }
    })
    expect(firstPatch.browserPagesByWorkspace?.['tab-dev']?.[0]).toMatchObject({
      url: 'http://localhost:5173',
      title: 'Vite Dev Server'
    })
    expect(firstPatch.browserTabsByWorktree?.[WT]?.[0]).toMatchObject({
      url: 'http://localhost:5173',
      title: 'Vite Dev Server'
    })

    // 2. Host reclaims and server publishes the recovered live generation.
    const afterFirst: WebSessionTabsSyncState = { ...initial, ...firstPatch }
    const secondPatch = adoptFrameDrawnClientHostedBrowserHandles(
      afterFirst,
      makeSnapshot('desktop-own', 2, 2),
      ENV,
      WT
    )
    expect(secondPatch.remoteBrowserPageHandlesByPageId?.['page-dev']?.placement).toEqual({
      kind: 'client',
      browserHostClientId: 'desktop-own',
      browserHostGeneration: 2,
      pageHostGeneration: 2
    })
  })

  it('ignores non-staged handles belonging to another environment or remote page', () => {
    const otherEnvState = makeState({ environmentId: 'env-other', remotePageId: 'page-dev' })
    const patch = adoptFrameDrawnClientHostedBrowserHandles(
      otherEnvState,
      makeSnapshot(RESTORED_BROWSER_CLIENT_HOST_ID, 0, 0),
      ENV,
      WT
    )
    expect(patch).toEqual({})
    expect(mocks.reclaimed).toEqual([])
  })

  it('legacy apply-browser-records and frame-drawn adoption set placedHere only for own host and clear it on explicit foreign host', () => {
    const empty = createTestStore().getState()
    const ownPatch = applyWebSessionTabsSnapshotWithContext(
      empty,
      makeSnapshot('desktop-own', 1, 1),
      ENV,
      10
    )
    expect(ownPatch.remoteBrowserPageHandlesByPageId?.['page-dev']).toMatchObject({
      environmentId: ENV,
      remotePageId: 'page-dev',
      placedHere: true
    })
    expect(mocks.reclaimed).toEqual([ENV])

    mocks.reclaimed.length = 0
    // Explicit foreign host ID must clear historical placedHere and never reclaim on either path.
    const foreignSnap = makeSnapshot('desktop-other', 2, 2)
    const legacyForeign = applyWebSessionTabsSnapshotWithContext(
      { ...empty, ...ownPatch },
      foreignSnap,
      ENV,
      20
    )
    const frameForeign = adoptFrameDrawnClientHostedBrowserHandles(
      makeState(ownPatch.remoteBrowserPageHandlesByPageId?.['page-dev']),
      foreignSnap,
      ENV,
      WT
    )
    expect(legacyForeign.remoteBrowserPageHandlesByPageId?.['page-dev']?.placedHere).toBeUndefined()
    expect(frameForeign.remoteBrowserPageHandlesByPageId?.['page-dev']?.placedHere).toBeUndefined()
    expect(mocks.reclaimed).toEqual([])
  })
})
