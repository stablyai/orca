import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { BrowserSessionProfile } from '../../../../shared/browser/workspaces/browser-workspace-types'

const mocks = vi.hoisted(() => ({
  fromId: vi.fn(),
  getBrowserExtensionProfile: vi.fn(),
  getBrowserExtensionSessionForProfile: vi.fn(),
  whenBrowserMainWindowReady: vi.fn(),
  createBrowserTabInRenderer: vi.fn(),
  closeBrowserTabInRenderer: vi.fn(),
  waitForTabRegistration: vi.fn(),
  getGuestWebContentsId: vi.fn(),
  getWebContentsIdByTabId: vi.fn(),
  getWorktreeIdForTab: vi.fn(),
  getActiveBrowserPageId: vi.fn(),
  assertBrowserExtensionProfilePresent: vi.fn(),
  browserExtensionSourceProfileId: vi.fn()
}))

vi.mock('electron', () => ({
  webContents: { fromId: mocks.fromId }
}))

vi.mock('../profile-sessions/browser-extension-session-loader', () => ({
  getBrowserExtensionProfile: mocks.getBrowserExtensionProfile,
  getBrowserExtensionSessionForProfile: mocks.getBrowserExtensionSessionForProfile
}))

vi.mock('../../guest-lifecycle/browser-main-window-readiness', () => ({
  whenBrowserMainWindowReady: mocks.whenBrowserMainWindowReady
}))

vi.mock('../../../runtime/browser/tabs/browser-tab-renderer-create', () => ({
  createBrowserTabInRenderer: mocks.createBrowserTabInRenderer
}))

vi.mock('../../../runtime/browser/tabs/browser-tab-renderer-close', () => ({
  closeBrowserTabInRenderer: mocks.closeBrowserTabInRenderer
}))

vi.mock('../../guest-lifecycle/browser-tab-registration-wait', () => ({
  waitForTabRegistration: mocks.waitForTabRegistration
}))

vi.mock('../../guest-lifecycle/manager/browser-manager', () => ({
  browserManager: {
    getGuestWebContentsId: mocks.getGuestWebContentsId,
    getWebContentsIdByTabId: mocks.getWebContentsIdByTabId,
    getWorktreeIdForTab: mocks.getWorktreeIdForTab
  }
}))

vi.mock('./browser-extension-tab-model', () => ({
  getActiveBrowserPageId: mocks.getActiveBrowserPageId
}))

vi.mock('../profile-sessions/browser-extension-profile-presence', () => ({
  assertBrowserExtensionProfilePresent: mocks.assertBrowserExtensionProfilePresent
}))

vi.mock('../profile-sessions/browser-extension-route-profiles', () => ({
  browserExtensionSourceProfileId: mocks.browserExtensionSourceProfileId
}))

import {
  browserExtensionTabTarget,
  resolveSessionSourcePageId
} from './browser-extension-tab-target'
import { openBrowserExtensionTab } from './browser-extension-tab-open'
import { BrowserExtensionApiError } from '../api-runtime/browser-extension-namespace-registry'

const EXT_ID = 'eiaeiblijfjekdanodkjadfinkhbfgcd'
const EXT_URL = `chrome-extension://${EXT_ID}/app.html`

type StubSession = {
  extensions: { getExtension: (id: string) => { id: string } | null }
}

type StubGuest = {
  id: number
  session: StubSession
  isDestroyed: () => boolean
  loadURL: ReturnType<typeof vi.fn>
}

function makeSession(loadedExtensionIds: string[] = []): StubSession {
  const loaded = new Set(loadedExtensionIds)
  return {
    extensions: {
      getExtension: (id: string) => (loaded.has(id) ? { id } : null)
    }
  }
}

function makeGuest(id: number, sess: StubSession, destroyed = false): StubGuest {
  return {
    id,
    session: sess,
    isDestroyed: () => destroyed,
    loadURL: vi.fn().mockResolvedValue(undefined)
  }
}

const ROUTE_PROFILE: BrowserSessionProfile = {
  id: 'route-abc123',
  scope: 'default',
  label: 'Default',
  partition: 'persist:orca-browser-v1-abc123',
  source: null
}

const LOCAL_PROFILE: BrowserSessionProfile = {
  id: 'default',
  scope: 'default',
  label: 'Default',
  partition: 'persist:orca-browser-default',
  source: null
}

describe('browserExtensionTabTarget & resolveSessionSourcePageId', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.browserExtensionSourceProfileId.mockImplementation((id: string) =>
      id.startsWith('route-') ? 'default' : id
    )
  })

  it('keeps local profiles targeting their own partition and SSH routes targeting their worktree', () => {
    expect(
      browserExtensionTabTarget(
        LOCAL_PROFILE,
        { worktreeId: 'wt-local' },
        {
          recentWorktreeId: () => 'wt-fallback',
          resolveClientHostedSourcePageId: () => undefined
        }
      )
    ).toEqual({
      kind: 'local',
      worktreeId: 'wt-local',
      profileId: 'default',
      partition: LOCAL_PROFILE.partition,
      fallbackWorktreeId: 'wt-fallback'
    })

    expect(
      browserExtensionTabTarget(
        ROUTE_PROFILE,
        {},
        {
          recentWorktreeId: () => 'wt-ssh',
          resolveClientHostedSourcePageId: () => 'page-1'
        }
      )
    ).toEqual({
      kind: 'local',
      worktreeId: 'wt-ssh',
      profileId: 'default',
      partition: undefined,
      fallbackWorktreeId: 'wt-ssh'
    })
  })

  it('targets a client-hosted source page for a This-device route profile with no local worktree', () => {
    expect(
      browserExtensionTabTarget(
        ROUTE_PROFILE,
        { sourcePageId: 'page-server-b' },
        {
          recentWorktreeId: () => undefined,
          resolveClientHostedSourcePageId: (_profileId, preferred) => preferred
        }
      )
    ).toEqual({
      kind: 'client-hosted',
      sourcePageId: 'page-server-b',
      profileId: 'default'
    })
  })

  it('fails cleanly when a route session has neither a local worktree nor any live page', () => {
    expect(() =>
      browserExtensionTabTarget(
        ROUTE_PROFILE,
        {},
        {
          recentWorktreeId: () => undefined,
          resolveClientHostedSourcePageId: () => undefined
        }
      )
    ).toThrow(BrowserExtensionApiError)
  })

  it('enforces partition isolation and priority across multiple server workspaces', () => {
    const serverASession = makeSession([EXT_ID])
    const serverBSession = makeSession([EXT_ID])
    const localSession = makeSession([EXT_ID])
    const guests = new Map<string, StubGuest>([
      ['page-local', makeGuest(1, localSession)],
      ['page-other-server', makeGuest(2, serverBSession)],
      ['page-dead', makeGuest(3, serverASession, true)],
      ['page-server-ws1', makeGuest(4, serverASession)],
      ['page-server-ws2', makeGuest(5, serverASession)]
    ])
    const resolveGuest = (id: string) => guests.get(id) ?? null

    // Never leaks into local, another server's partition, or a destroyed guest.
    expect(
      resolveSessionSourcePageId(
        serverASession,
        ['page-local', 'page-other-server', 'page-dead'],
        resolveGuest
      )
    ).toBeUndefined()

    // Explicit caller/opener page in workspace 2 wins over active page in workspace 1.
    expect(
      resolveSessionSourcePageId(
        serverASession,
        ['page-server-ws2', 'page-server-ws1'],
        resolveGuest
      )
    ).toBe('page-server-ws2')

    // Falls back to active page in the same route session when preferred is from another partition.
    expect(
      resolveSessionSourcePageId(
        serverASession,
        ['page-other-server', 'page-server-ws1', 'page-server-ws2'],
        resolveGuest
      )
    ).toBe('page-server-ws1')
  })
})

describe('openBrowserExtensionTab on This-device route profiles', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.browserExtensionSourceProfileId.mockImplementation((id: string) =>
      id.startsWith('route-') ? 'default' : id
    )
    mocks.getBrowserExtensionProfile.mockReturnValue(ROUTE_PROFILE)
    mocks.whenBrowserMainWindowReady.mockResolvedValue({ id: 42 })
    mocks.closeBrowserTabInRenderer.mockResolvedValue(undefined)
    mocks.waitForTabRegistration.mockResolvedValue(undefined)
    mocks.getWorktreeIdForTab.mockReturnValue(undefined)
  })

  it('creates a blank client-hosted tab for chrome-extension:// URLs and loads the extension page locally', async () => {
    const routeSession = makeSession([EXT_ID])
    const sourceGuest = makeGuest(101, routeSession)
    const createdGuest = makeGuest(202, routeSession)
    const guestsById = new Map<number, StubGuest>([
      [101, sourceGuest],
      [202, createdGuest]
    ])
    const pageToGuest = new Map<string, number>([['page-active', 101]])

    mocks.getBrowserExtensionSessionForProfile.mockReturnValue(routeSession)
    mocks.getActiveBrowserPageId.mockReturnValue('page-active')
    mocks.getWebContentsIdByTabId.mockReturnValue(pageToGuest)
    mocks.getGuestWebContentsId.mockImplementation(
      (pageId: string) => pageToGuest.get(pageId) ?? null
    )
    mocks.fromId.mockImplementation((id: number) => guestsById.get(id))
    mocks.createBrowserTabInRenderer.mockImplementation(async () => {
      pageToGuest.set('page-created', 202)
      return { browserPageId: 'page-created' }
    })

    const tabId = await openBrowserExtensionTab(ROUTE_PROFILE.id, EXT_URL, { active: true })

    expect(tabId).toBe(202)
    // The paired server receives about:blank, never chrome-extension://.
    expect(mocks.createBrowserTabInRenderer).toHaveBeenCalledWith(
      expect.any(Object),
      'about:blank',
      undefined,
      undefined,
      undefined,
      true,
      undefined,
      undefined,
      undefined,
      'page-active'
    )
    expect(createdGuest.loadURL).toHaveBeenCalledWith(EXT_URL)
  })

  it('refuses and does not load chrome-extension:// if the created tab lands in another session', async () => {
    const routeSession = makeSession([EXT_ID])
    const otherSession = makeSession([EXT_ID])
    const sourceGuest = makeGuest(101, routeSession)
    const leakedGuest = makeGuest(202, otherSession)
    const guestsById = new Map<number, StubGuest>([
      [101, sourceGuest],
      [202, leakedGuest]
    ])
    const pageToGuest = new Map<string, number>([['page-active', 101]])

    mocks.getBrowserExtensionSessionForProfile.mockReturnValue(routeSession)
    mocks.getActiveBrowserPageId.mockReturnValue('page-active')
    mocks.getWebContentsIdByTabId.mockReturnValue(pageToGuest)
    mocks.getGuestWebContentsId.mockImplementation(
      (pageId: string) => pageToGuest.get(pageId) ?? null
    )
    mocks.fromId.mockImplementation((id: number) => guestsById.get(id))
    mocks.createBrowserTabInRenderer.mockImplementation(async () => {
      pageToGuest.set('page-leaked', 202)
      return { browserPageId: 'page-leaked' }
    })

    await expect(
      openBrowserExtensionTab(ROUTE_PROFILE.id, EXT_URL, { active: true })
    ).rejects.toThrow(BrowserExtensionApiError)
    expect(leakedGuest.loadURL).not.toHaveBeenCalled()
    expect(mocks.closeBrowserTabInRenderer).toHaveBeenCalledWith(42, 'page-leaked', undefined, {
      allowClientHosted: true
    })
  })

  it('closes the newly created client-hosted tab if registration times out or the extension unloads', async () => {
    const routeSession = makeSession([EXT_ID])
    const sourceGuest = makeGuest(101, routeSession)
    const guestsById = new Map<number, StubGuest>([[101, sourceGuest]])
    const pageToGuest = new Map<string, number>([['page-active', 101]])

    mocks.getBrowserExtensionSessionForProfile.mockReturnValue(routeSession)
    mocks.getActiveBrowserPageId.mockReturnValue('page-active')
    mocks.getWebContentsIdByTabId.mockReturnValue(pageToGuest)
    mocks.getGuestWebContentsId.mockImplementation(
      (pageId: string) => pageToGuest.get(pageId) ?? null
    )
    mocks.fromId.mockImplementation((id: number) => guestsById.get(id))
    mocks.createBrowserTabInRenderer.mockResolvedValue({ browserPageId: 'page-late' })
    mocks.waitForTabRegistration.mockRejectedValueOnce(new Error('Tab registration timed out'))

    await expect(
      openBrowserExtensionTab(ROUTE_PROFILE.id, EXT_URL, { active: true })
    ).rejects.toThrow('Tab registration timed out')
    expect(mocks.closeBrowserTabInRenderer).toHaveBeenCalledWith(42, 'page-late', undefined, {
      allowClientHosted: true
    })

    // Missing extension must fail before creating a tab on the paired server.
    mocks.createBrowserTabInRenderer.mockClear()
    mocks.closeBrowserTabInRenderer.mockClear()
    const emptySession = makeSession([])
    const emptySourceGuest = makeGuest(101, emptySession)
    guestsById.set(101, emptySourceGuest)
    mocks.getBrowserExtensionSessionForProfile.mockReturnValue(emptySession)

    await expect(
      openBrowserExtensionTab(ROUTE_PROFILE.id, EXT_URL, { active: true })
    ).rejects.toThrow(BrowserExtensionApiError)
    expect(mocks.createBrowserTabInRenderer).not.toHaveBeenCalled()
  })

  it('passes regular https URLs directly to client-hosted creation without a second loadURL', async () => {
    const routeSession = makeSession([EXT_ID])
    const sourceGuest = makeGuest(101, routeSession)
    const createdGuest = makeGuest(203, routeSession)
    const guestsById = new Map<number, StubGuest>([
      [101, sourceGuest],
      [203, createdGuest]
    ])
    const pageToGuest = new Map<string, number>([['page-active', 101]])

    mocks.getBrowserExtensionSessionForProfile.mockReturnValue(routeSession)
    mocks.getActiveBrowserPageId.mockReturnValue('page-active')
    mocks.getWebContentsIdByTabId.mockReturnValue(pageToGuest)
    mocks.getGuestWebContentsId.mockImplementation(
      (pageId: string) => pageToGuest.get(pageId) ?? null
    )
    mocks.fromId.mockImplementation((id: number) => guestsById.get(id))
    mocks.createBrowserTabInRenderer.mockImplementation(async () => {
      pageToGuest.set('page-web', 203)
      return { browserPageId: 'page-web' }
    })

    const tabId = await openBrowserExtensionTab(
      ROUTE_PROFILE.id,
      'https://app.dashlane.com/login',
      {
        active: false,
        sourcePageId: 'page-active'
      }
    )

    expect(tabId).toBe(203)
    expect(mocks.createBrowserTabInRenderer).toHaveBeenCalledWith(
      expect.any(Object),
      'https://app.dashlane.com/login',
      undefined,
      undefined,
      undefined,
      false,
      undefined,
      undefined,
      undefined,
      'page-active'
    )
    expect(createdGuest.loadURL).not.toHaveBeenCalled()
  })
})
