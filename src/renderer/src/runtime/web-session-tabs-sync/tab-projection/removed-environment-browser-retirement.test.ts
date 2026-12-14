import { beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  BrowserPage,
  BrowserWorkspace
} from '../../../../../shared/browser/workspaces/browser-workspace-types'
import { folderWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import { installSharedBotHostCatalog } from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'
import { applyWebSessionTabsSnapshot } from '../snapshots/snapshot-api'
import { isLiveEnvironment, type MirrorRowOwnershipState } from '../identity/mirror-row-ownership'
import { browserWorkspaceOwnedByRemovedEnvironment } from './removed-environment-browser-retirement'
import {
  NOW,
  makeSnapshot,
  makeState,
  resetWebSessionTabsSyncTestState
} from '../testing/web-session-tabs-sync.test-fixture'

const REMOVED_ENV = 'env-removed-a'
const LIVE_PEER_ENV = 'env-live-peer'
const SHARED_ENV = 'env-shared-host-b'
const FOLDER_KEY = folderWorkspaceKey('aaaa1111-bbbb-4ccc-8ddd-eeee22223333')
const GROUP = 'group-1'

function makeBrowser(
  workspaceId: string,
  pageId: string,
  browserRuntimeEnvironmentId?: string | null
): { workspace: BrowserWorkspace; page: BrowserPage } {
  const page: BrowserPage = {
    id: pageId,
    workspaceId,
    worktreeId: FOLDER_KEY,
    url: `https://example.com/${pageId}`,
    title: pageId,
    loading: false,
    faviconUrl: null,
    canGoBack: false,
    canGoForward: false,
    loadError: null,
    createdAt: NOW,
    ...(browserRuntimeEnvironmentId !== undefined ? { browserRuntimeEnvironmentId } : {})
  }
  return {
    page,
    workspace: {
      id: workspaceId,
      worktreeId: FOLDER_KEY,
      activePageId: pageId,
      pageIds: [pageId],
      url: page.url,
      title: page.title,
      loading: false,
      faviconUrl: null,
      canGoBack: false,
      canGoForward: false,
      loadError: null,
      createdAt: NOW
    }
  }
}

function makeStateWithStrayBrowsers(
  ownership: Pick<
    MirrorRowOwnershipState,
    'removedRuntimeEnvironmentIds' | 'runtimeEnvironments' | 'runtimeEnvironmentCatalogSettled'
  > & { runtimeEnvironmentCatalogHydrated?: boolean }
): MirrorRowOwnershipState & { runtimeEnvironmentCatalogHydrated?: boolean } {
  const removedServer = makeBrowser('bws-removed-server', 'page-removed-server', REMOVED_ENV)
  const removedClient = makeBrowser('bws-removed-client', 'page-removed-client', REMOVED_ENV)
  const livePeer = makeBrowser('bws-live-peer', 'page-live-peer', LIVE_PEER_ENV)
  const localTab = makeBrowser('bws-local', 'page-local', null)
  const legacyTab = makeBrowser('bws-legacy', 'page-legacy', undefined)

  return {
    ...makeState({
      activeWorktreeId: FOLDER_KEY,
      browserTabsByWorktree: {
        [FOLDER_KEY]: [
          removedServer.workspace,
          removedClient.workspace,
          livePeer.workspace,
          localTab.workspace,
          legacyTab.workspace
        ]
      },
      browserPagesByWorkspace: {
        'bws-removed-server': [removedServer.page],
        'bws-removed-client': [removedClient.page],
        'bws-live-peer': [livePeer.page],
        'bws-local': [localTab.page],
        'bws-legacy': [legacyTab.page]
      },
      remoteBrowserPageHandlesByPageId: {
        'page-removed-client': {
          environmentId: REMOVED_ENV,
          remotePageId: 'page-removed-client',
          restoredFromSession: true,
          restoredClientHosted: true
        },
        'page-live-peer': {
          environmentId: LIVE_PEER_ENV,
          remotePageId: 'page-live-peer'
        }
      },
      unifiedTabsByWorktree: {
        [FOLDER_KEY]: [
          {
            id: 'tab-removed-server',
            entityId: 'bws-removed-server',
            groupId: GROUP,
            worktreeId: FOLDER_KEY,
            executionHostId: `runtime:${REMOVED_ENV}`,
            contentType: 'browser',
            label: 'Doc One',
            customLabel: null,
            color: null,
            sortOrder: 0,
            createdAt: NOW
          },
          {
            id: 'tab-removed-client',
            entityId: 'bws-removed-client',
            groupId: GROUP,
            worktreeId: FOLDER_KEY,
            executionHostId: `runtime:${REMOVED_ENV}`,
            contentType: 'browser',
            label: 'Doc Two',
            customLabel: null,
            color: null,
            sortOrder: 1,
            createdAt: NOW
          },
          {
            id: 'tab-live-peer',
            entityId: 'bws-live-peer',
            groupId: GROUP,
            worktreeId: FOLDER_KEY,
            executionHostId: `runtime:${LIVE_PEER_ENV}`,
            contentType: 'browser',
            label: 'Peer',
            customLabel: null,
            color: null,
            sortOrder: 2,
            createdAt: NOW
          },
          {
            id: 'tab-local',
            entityId: 'bws-local',
            groupId: GROUP,
            worktreeId: FOLDER_KEY,
            contentType: 'browser',
            label: 'Local',
            customLabel: null,
            color: null,
            sortOrder: 3,
            createdAt: NOW
          },
          {
            id: 'tab-legacy',
            entityId: 'bws-legacy',
            groupId: GROUP,
            worktreeId: FOLDER_KEY,
            contentType: 'browser',
            label: 'Legacy',
            customLabel: null,
            color: null,
            sortOrder: 4,
            createdAt: NOW
          }
        ]
      },
      groupsByWorktree: {
        [FOLDER_KEY]: [
          {
            id: GROUP,
            worktreeId: FOLDER_KEY,
            activeTabId: 'tab-removed-client',
            tabOrder: [
              'tab-removed-server',
              'tab-removed-client',
              'tab-live-peer',
              'tab-local',
              'tab-legacy'
            ]
          }
        ]
      },
      layoutByWorktree: { [FOLDER_KEY]: { type: 'leaf', groupId: GROUP } },
      activeGroupIdByWorktree: { [FOLDER_KEY]: GROUP },
      activeBrowserTabIdByWorktree: { [FOLDER_KEY]: 'bws-removed-client' }
    }),
    ...ownership
  }
}

const LIVE_PEER_ENVIRONMENT = {
  id: LIVE_PEER_ENV,
  name: 'Peer',
  createdAt: NOW,
  updatedAt: NOW,
  lastUsedAt: NOW,
  runtimeId: null,
  preferredEndpointId: 'ep-1',
  endpoints: [{ id: 'ep-1', kind: 'websocket' as const, label: 'Peer', endpoint: 'ws://peer:6768' }]
}

describe('removed-environment browser retirement', () => {
  beforeEach(() => resetWebSessionTabsSyncTestState())

  it('retires browser tabs stamped with a removed environment when another host publishes a snapshot, keeping live peer, local, and old-format tabs', () => {
    const state = makeStateWithStrayBrowsers({
      removedRuntimeEnvironmentIds: new Set([REMOVED_ENV]),
      runtimeEnvironmentCatalogSettled: true,
      runtimeEnvironments: [LIVE_PEER_ENVIRONMENT]
    })

    const next = {
      ...state,
      ...applyWebSessionTabsSnapshot(
        state,
        makeSnapshot(
          [
            {
              type: 'agent-session',
              id: 'agent-session:home-1',
              sessionId: 'home-1',
              agent: 'claude',
              title: 'Home',
              isActive: true
            }
          ],
          {
            worktree: FOLDER_KEY,
            activeTabId: 'agent-session:home-1',
            activeTabType: 'agent-session'
          }
        ),
        SHARED_ENV,
        NOW + 1
      )
    }

    expect(next.browserTabsByWorktree[FOLDER_KEY]?.map((b) => b.id)).toEqual([
      'bws-live-peer',
      'bws-local',
      'bws-legacy'
    ])
    expect(next.browserPagesByWorkspace['bws-removed-server']).toBeUndefined()
    expect(next.browserPagesByWorkspace['bws-removed-client']).toBeUndefined()
    expect(next.remoteBrowserPageHandlesByPageId['page-removed-client']).toBeUndefined()
    expect(next.remoteBrowserPageHandlesByPageId['page-live-peer']?.environmentId).toBe(
      LIVE_PEER_ENV
    )
    expect(
      (next.unifiedTabsByWorktree[FOLDER_KEY] ?? [])
        .filter((tab) => tab.contentType === 'browser')
        .map((tab) => tab.entityId)
    ).toEqual(['bws-live-peer', 'bws-local', 'bws-legacy'])
  })

  it('retires unlisted dead-environment browser tabs after restart once runtime and shared catalogs settle', async () => {
    vi.stubGlobal('window', {
      api: {
        sharedBotHosts: {
          onChanged: () => () => {},
          list: async () => ({
            sharing: true,
            hosts: [
              {
                shareId: 'share-1111-2222-3333',
                environmentId: SHARED_ENV,
                botId: 'agent-1',
                botName: 'Shared Workspace',
                ownerName: 'Owner',
                link: 'live' as const
              }
            ],
            requests: []
          })
        }
      }
    })
    const stopCatalog = installSharedBotHostCatalog()
    await Promise.resolve()
    try {
      const state = makeStateWithStrayBrowsers({
        removedRuntimeEnvironmentIds: new Set(),
        runtimeEnvironmentCatalogSettled: true,
        runtimeEnvironmentCatalogHydrated: true,
        runtimeEnvironments: [LIVE_PEER_ENVIRONMENT]
      })

      const next = {
        ...state,
        ...applyWebSessionTabsSnapshot(
          state,
          makeSnapshot([], { worktree: FOLDER_KEY, activeTabId: null }),
          SHARED_ENV,
          NOW + 1
        )
      }

      expect(next.browserTabsByWorktree[FOLDER_KEY]?.map((b) => b.id)).toEqual([
        'bws-live-peer',
        'bws-local',
        'bws-legacy'
      ])
      expect(next.browserPagesByWorkspace['bws-removed-server']).toBeUndefined()
      expect(next.browserPagesByWorkspace['bws-removed-client']).toBeUndefined()

      // Failed paired-server read (settled=true, hydrated=false, list=[]) must keep peer tabs.
      const failedReadState = makeStateWithStrayBrowsers({
        removedRuntimeEnvironmentIds: new Set(),
        runtimeEnvironmentCatalogSettled: true,
        runtimeEnvironmentCatalogHydrated: false,
        runtimeEnvironments: []
      })
      const afterFailedRead = {
        ...failedReadState,
        ...applyWebSessionTabsSnapshot(
          failedReadState,
          makeSnapshot([], { worktree: FOLDER_KEY, activeTabId: null }),
          SHARED_ENV,
          NOW + 2
        )
      }
      expect(afterFailedRead.browserTabsByWorktree[FOLDER_KEY]?.map((b) => b.id)).toEqual([
        'bws-removed-server',
        'bws-removed-client',
        'bws-live-peer',
        'bws-local',
        'bws-legacy'
      ])
    } finally {
      stopCatalog()
      vi.unstubAllGlobals()
    }
  })

  describe("a removed machine's relayed WSL host", () => {
    // The machine's own WSL host reaches this window only through it, so it went with it.
    const RELAYED = 'relayed-wsl:desk-pc:wsl%3AUbuntu'
    const removed = new Set(['desk-pc'])

    it('is no live environment, before the catalog settles too', () => {
      expect(
        isLiveEnvironment(
          { removedRuntimeEnvironmentIds: removed, runtimeEnvironmentCatalogSettled: false },
          RELAYED
        )
      ).toBe(false)
    })

    it('owns its browser pages as a removed environment, catalog unread or not', () => {
      const tab = makeBrowser('bws-relayed', 'page-relayed', RELAYED)
      const state = {
        ...makeState({ browserPagesByWorkspace: { 'bws-relayed': [tab.page] } }),
        removedRuntimeEnvironmentIds: removed,
        runtimeEnvironmentCatalogSettled: false,
        runtimeEnvironmentCatalogHydrated: false
      }
      expect(browserWorkspaceOwnedByRemovedEnvironment(state, tab.workspace, SHARED_ENV)).toBe(true)
    })
  })
})
