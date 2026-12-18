import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BrowserPage } from '../../../../../shared/browser/workspaces/browser-workspace-types'
import {
  installSharedBotHostCatalog,
  sharedBotHostsAnswered
} from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'
import {
  isFrameDrawnServerWorkspace,
  setFrameDrawnServerWorkspaces
} from '@/runtime/web-session-tabs-sync/frame-drawn/frame-drawn-server-workspace-set'
import { planBrowserWorkspaceTabClose } from './browser-workspace-tab-close-plan'

const KNOWN = 'env-known-1'
const UNKNOWN = 'env-gone-1'

type PlanState = Parameters<typeof planBrowserWorkspaceTabClose>[0]['state']

function page(workspaceId: string, index: number, owner: string | null): BrowserPage {
  return {
    id: `${workspaceId}-page-${index}`,
    workspaceId,
    worktreeId: 'wt-1',
    url: 'https://example.com/',
    title: 'Example',
    loading: false,
    faviconUrl: null,
    canGoBack: false,
    canGoForward: false,
    loadError: null,
    createdAt: 1,
    browserRuntimeEnvironmentId: owner
  }
}

function stateWith(ownersByWorkspace: Record<string, (string | null)[]>): PlanState {
  return {
    browserPagesByWorkspace: Object.fromEntries(
      Object.entries(ownersByWorkspace).map(([workspaceId, owners]) => [
        workspaceId,
        owners.map((owner, index) => page(workspaceId, index, owner))
      ])
    ),
    remoteBrowserPageHandlesByPageId: {},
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
        endpoints: [{ id: 'ep-1', kind: 'websocket', label: 'Known', endpoint: 'ws://known:6768' }]
      }
    ]
  }
}

function plan(state: PlanState, workspaceId: string, focusedEnvironmentId: string | null = null) {
  return planBrowserWorkspaceTabClose({
    state,
    workspaceId,
    focusedEnvironmentId,
    isEnvironmentActive: (environmentId) => Boolean(environmentId?.trim())
  })
}

const LOCAL_CLOSE = { hostEnvironmentIds: [], closesLocally: true, removesVisibleTab: true }
const KNOWN_HOST_CLOSE = {
  hostEnvironmentIds: [KNOWN],
  closesLocally: false,
  removesVisibleTab: false
}

describe('planBrowserWorkspaceTabClose', () => {
  let stopCatalog = (): void => {}

  // Until main lists the shared hosts, any server may still be one and counts as known.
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

  it('targets the same server before and after adopting a frame-drawn page', () => {
    const state = stateWith({ ws: [null], desktop: [null] })
    const page = state.browserPagesByWorkspace.ws![0]!
    delete page.browserRuntimeEnvironmentId
    setFrameDrawnServerWorkspaces(KNOWN, new Set([page.worktreeId]))
    try {
      const owner = isFrameDrawnServerWorkspace(KNOWN, page.worktreeId) ? KNOWN : null
      expect(plan(state, 'ws')).toEqual(LOCAL_CLOSE)
      expect(plan(state, 'desktop', owner)).toEqual(LOCAL_CLOSE)
      expect(plan(state, 'ws', owner)).toEqual(KNOWN_HOST_CLOSE)
      state.remoteBrowserPageHandlesByPageId[page.id] = {
        environmentId: KNOWN,
        remotePageId: page.id
      }
      expect(plan(state, 'ws', owner)).toEqual(KNOWN_HOST_CLOSE)
    } finally {
      setFrameDrawnServerWorkspaces(KNOWN, new Set())
    }
  })

  it('closes a tab locally when its page names a server that is no longer known', () => {
    expect(plan(stateWith({ ws: [UNKNOWN] }), 'ws')).toEqual(LOCAL_CLOSE)
  })

  it('plans each tab of a mixed Close Others by its own owner', () => {
    const state = stateWith({
      gone: [UNKNOWN],
      known: [KNOWN],
      local: [null],
      both: [KNOWN, UNKNOWN]
    })
    expect({
      gone: plan(state, 'gone'),
      known: plan(state, 'known'),
      local: plan(state, 'local'),
      both: plan(state, 'both'),
      // A failed paired-server read lists nothing; it must not make a server unknown.
      unread: plan(
        { ...state, runtimeEnvironmentCatalogHydrated: false, runtimeEnvironments: [] },
        'known'
      )
    }).toEqual({
      unread: KNOWN_HOST_CLOSE,
      gone: LOCAL_CLOSE,
      known: KNOWN_HOST_CLOSE,
      local: LOCAL_CLOSE,
      both: KNOWN_HOST_CLOSE
    })
  })

  it("closes locally a tab on a removed machine's relayed WSL host, catalog unread or not", () => {
    // The machine's own WSL host reaches this window only through it, so it went with it.
    const relayed = 'relayed-wsl:desk-pc:wsl%3AUbuntu'
    const state = {
      ...stateWith({ ws: [relayed] }),
      removedRuntimeEnvironmentIds: new Set(['desk-pc'])
    }
    expect([
      plan(state, 'ws'),
      plan({ ...state, runtimeEnvironmentCatalogHydrated: false, runtimeEnvironments: [] }, 'ws')
    ]).toEqual([LOCAL_CLOSE, LOCAL_CLOSE])
  })
})
