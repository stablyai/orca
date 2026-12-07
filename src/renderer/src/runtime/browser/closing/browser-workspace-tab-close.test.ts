import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BrowserPage } from '../../../../../shared/browser/workspaces/browser-workspace-types'
import {
  installSharedBotHostCatalog,
  sharedBotHostsAnswered
} from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'
import type { PendingClientHostedBrowserClose } from './client-hosted-browser-close-intents'
import { closeBrowserWorkspaceTabOnHosts } from './browser-workspace-tab-close'

const KNOWN = 'env-known-1'
const UNKNOWN = 'env-gone-1'

vi.mock('../../web-session-tabs-sync/actions/web-runtime-session-tab-lifecycle', () => ({
  closeWebRuntimeSessionTab: vi.fn(async () => 'applied')
}))

function page(id: string): BrowserPage {
  return {
    id,
    workspaceId: 'ws',
    worktreeId: 'wt-1',
    url: 'https://example.com/',
    title: 'Example',
    loading: false,
    faviconUrl: null,
    canGoBack: false,
    canGoForward: false,
    loadError: null,
    createdAt: 1
  }
}

describe('closeBrowserWorkspaceTabOnHosts', () => {
  let stopCatalog = (): void => {}

  beforeEach(async () => {
    vi.stubGlobal('window', {
      api: {
        sharedBotHosts: {
          onChanged: () => () => {},
          list: async () => ({ sharing: true, hosts: [], requests: [] })
        }
      }
    })
    stopCatalog = installSharedBotHostCatalog()
    await sharedBotHostsAnswered()
  })

  afterEach(() => {
    stopCatalog()
    vi.unstubAllGlobals()
  })

  it('holds a close for an unknown owner it skipped while a known owner takes the host close', async () => {
    const recorded: PendingClientHostedBrowserClose[] = []
    const plan = closeBrowserWorkspaceTabOnHosts({
      state: {
        browserPagesByWorkspace: { ws: [page('page-known'), page('page-gone')] },
        remoteBrowserPageHandlesByPageId: {
          'page-known': {
            environmentId: KNOWN,
            remotePageId: 'remote-known',
            restoredClientHosted: true
          },
          'page-gone': {
            environmentId: UNKNOWN,
            remotePageId: 'remote-gone',
            restoredClientHosted: true
          }
        },
        recordClientHostedBrowserCloseIntents: (closes) => recorded.push(...closes),
        removedRuntimeEnvironmentIds: new Set<string>(),
        runtimeEnvironmentCatalogSettled: true,
        runtimeEnvironmentCatalogHydrated: true,
        runtimeEnvironments: [
          {
            id: KNOWN,
            name: 'Known',
            createdAt: 1,
            updatedAt: 1,
            lastUsedAt: 1,
            runtimeId: null,
            preferredEndpointId: 'ep-1',
            endpoints: [
              { id: 'ep-1', kind: 'websocket', label: 'Known', endpoint: 'ws://known:6768' }
            ]
          }
        ]
      },
      worktreeId: 'wt-1',
      workspaceId: 'ws',
      visibleTabId: 'tab-1',
      focusedEnvironmentId: null
    })
    await vi.waitFor(() => expect(recorded.length).toBeGreaterThan(0))

    expect(plan.hostEnvironmentIds).toEqual([KNOWN])
    expect(recorded).toEqual([
      { environmentId: UNKNOWN, browserPageId: 'remote-gone', worktreeId: 'wt-1' }
    ])
  })
})
