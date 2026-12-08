import { EventEmitter } from 'node:events'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { getDefaultWorkspaceSession } from '../../../../shared/orca-profiles/constants'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import { installBrowserGuestUnloadPolicy } from '../../guest-lifecycle/navigation/browser-guest-unload-policy'
import {
  admitBrowserPageAttach,
  associateBrowserPageAttach,
  closeBrowserMemoryPage,
  prepareBrowserPageAttach,
  reserveBrowserPageDiscard,
  startBrowserPageAttach,
  waitForBrowserPageReady
} from '../../guest-lifecycle/browser-page-memory'
import {
  forgetBrowserPageGuestsGone,
  listDiscardedBrowserTabs,
  setSavedBrowserTabsSource
} from './browser-extension-discarded-tabs'
import {
  announceRegisteredBrowserExtensionTab,
  observeBrowserExtensionTabLifecycle
} from './browser-extension-tab-lifecycle'

const mocks = vi.hoisted(() => ({
  guests: new Map<number, Electron.WebContents>(),
  guestIdByPage: new Map<string, number>(),
  pageByGuestId: new Map<number, string>(),
  session: {}
}))

vi.mock('electron', () => ({
  webContents: {
    fromId: (id: number) => mocks.guests.get(id)
  }
}))

vi.mock('../../guest-lifecycle/manager/browser-manager', () => ({
  browserManager: {
    getGuestWebContentsId: (pageId: string) => mocks.guestIdByPage.get(pageId) ?? null,
    getTabIdForWebContentsId: (wcId: number) => mocks.pageByGuestId.get(wcId) ?? null
  }
}))

vi.mock('../api-runtime/browser-extension-api-host', () => ({
  emitBrowserExtensionEvent: vi.fn(),
  getBrowserExtensionProfileIdForSession: () => 'default'
}))

vi.mock('../profile-sessions/browser-extension-session-loader', () => ({
  getBrowserExtensionProfileForPartition: (partition: string) =>
    partition === 'persist:profile' ? { id: 'default' } : null,
  getBrowserExtensionSessionForProfile: () => mocks.session
}))

vi.mock('./browser-extension-window-model', () => ({
  getBrowserExtensionMainWindow: () => ({ id: 1 })
}))

vi.mock('../browser-extension-support', () => ({
  isBrowserExtensionSupportEnabled: () => true
}))

vi.mock('../profile-sessions/browser-extension-page-start', () => ({
  whenBrowserExtensionsReadyForPage: () => null
}))

vi.mock('./browser-extension-tab-model', () => ({
  describeBrowserExtensionTab: () => ({}),
  getActiveBrowserPageId: () => null,
  recordActiveBrowserPage: vi.fn(),
  replaceActivatedBrowserTabId: vi.fn(),
  resolveBrowserExtensionTab: (id: number) =>
    mocks.guests.has(id) ? { windowId: 1, windowType: 'normal' } : null
}))

vi.mock('../actions/browser-extension-action-registry', () => ({
  forgetBrowserExtensionActionTab: vi.fn()
}))

vi.mock('../side-panel/browser-extension-side-panel-options', () => ({
  forgetSidePanelTabOptions: () => false
}))

vi.mock('../side-panel/browser-extension-side-panel-host', () => ({
  closeBrowserExtensionSidePanelsForTab: vi.fn(),
  publishBrowserExtensionSidePanels: vi.fn()
}))

vi.mock('../permissions/browser-extension-active-tab', () => ({
  revokeBrowserExtensionActiveTab: vi.fn()
}))

vi.mock('../../../runtime/rpc/callers/active-call', () => ({
  getActiveRpcCaller: () => ({ kind: 'desktop' })
}))

vi.mock('../../../window/visibility/renderer-publication-throttle', () => ({
  rendererPublicationThrottle: { acquire: () => () => {} }
}))

vi.mock('../../guest-lifecycle/manager/registration/browser-guest-discard-protection', () => ({
  readBrowserGuestDiscardProtection: () => ({ protection: 'discardable' }),
  noteBrowserGuestFormData: () => {}
}))

function createGuest(pageId: string, id: number, url: string): Electron.WebContents {
  const partition = 'persist:profile'
  const marker = prepareBrowserPageAttach(pageId, 99, partition, url)
  admitBrowserPageAttach(marker, 99, partition)
  let finishLoad!: () => void
  const load = new Promise<void>((resolve) => {
    finishLoad = resolve
  })
  let destroyed = false
  const events = new EventEmitter()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: deterministic WebContents fixture for unload/lifecycle events.
  const guest = Object.assign(events, {
    id,
    session: mocks.session,
    hostWebContents: { id: 99 },
    getType: () => 'webview',
    getURL: () => url,
    isDestroyed: () => destroyed,
    isLoading: () => false,
    isLoadingMainFrame: () => false,
    isDevToolsOpened: () => false,
    debugger: { isAttached: () => false },
    loadURL: () => load,
    navigationHistory: {
      getAllEntries: () => [{ url, title: 'Saved Page', pageState: 'BAAAACgAAAA=' }],
      getEntryAtIndex: () => ({ pageState: 'BAAAACgAAAA=' }),
      getActiveIndex: () => 0,
      restore: () => load
    },
    close: ({ waitForBeforeUnload }: { waitForBeforeUnload?: boolean } = {}) => {
      if (waitForBeforeUnload) {
        events.emit('-before-unload-fired', { preventDefault: () => {} }, true)
        return
      }
      events.emit('close')
      destroyed = true
      mocks.guests.delete(id)
      mocks.guestIdByPage.delete(pageId)
      mocks.pageByGuestId.delete(id)
      events.emit('destroyed')
    }
  }) as unknown as Electron.WebContents

  mocks.guests.set(id, guest)
  mocks.guestIdByPage.set(pageId, id)
  mocks.pageByGuestId.set(id, pageId)
  associateBrowserPageAttach(guest)
  installBrowserGuestUnloadPolicy(guest)
  observeBrowserExtensionTabLifecycle(guest)
  announceRegisteredBrowserExtensionTab(pageId, id)
  startBrowserPageAttach(guest)
  guest.emit('did-start-navigation', { url, isSameDocument: false, isMainFrame: true })
  guest.emit('did-navigate', {}, url)
  guest.emit('did-finish-load')
  finishLoad()
  return guest
}

function savedSessionWith(pageId: string, url: string): WorkspaceSessionState {
  return {
    ...getDefaultWorkspaceSession(),
    browserTabsByWorktree: {
      'repo::/wt': [
        {
          id: 'bw-1',
          worktreeId: 'repo::/wt',
          url,
          title: 'Browser',
          loading: false,
          faviconUrl: null,
          canGoBack: false,
          canGoForward: false,
          loadError: null,
          createdAt: 1,
          sessionPartition: 'persist:profile'
        }
      ]
    },
    browserPagesByWorkspace: {
      'bw-1': [
        {
          id: pageId,
          workspaceId: 'bw-1',
          worktreeId: 'repo::/wt',
          url,
          title: 'Saved Page',
          loading: false,
          faviconUrl: null,
          canGoBack: false,
          canGoForward: false,
          loadError: null,
          createdAt: 1
        }
      ]
    }
  }
}

describe('evicted browser pages re-list to extensions without unchanged session saves', () => {
  const pageIds = ['evicted-page', 'closed-page']

  afterEach(() => {
    for (const id of pageIds) {
      closeBrowserMemoryPage(id)
    }
    forgetBrowserPageGuestsGone()
    setSavedBrowserTabsSource(null, () => null)
    mocks.guests.clear()
    mocks.guestIdByPage.clear()
    mocks.pageByGuestId.clear()
  })

  it('re-lists a page immediately after reserveBrowserPageDiscard with zero session writes', async () => {
    const pageId = 'evicted-page'
    const url = 'https://evicted.example.test/'
    const saved = savedSessionWith(pageId, url)
    setSavedBrowserTabsSource(
      {
        getWorkspaceSessionHostIds: () => [LOCAL_EXECUTION_HOST_ID],
        getWorkspaceSession: () => saved,
        onWorkspaceSessionWritten: () => () => {}
      },
      () => 'persist:profile'
    )

    const guest = createGuest(pageId, 101, url)
    await waitForBrowserPageReady(pageId, guest)
    expect(listDiscardedBrowserTabs()).toEqual([])

    expect(await reserveBrowserPageDiscard(pageId, guest)).toBe(true)

    expect(listDiscardedBrowserTabs().map((tab) => tab.browserPageId)).toEqual([pageId])
    expect(listDiscardedBrowserTabs()[0]?.url).toBe(url)
  })

  it('still hides a non-evicted destroyed guest until a session write settles', async () => {
    const pageId = 'closed-page'
    const url = 'https://closed.example.test/'
    const saved = savedSessionWith(pageId, url)
    setSavedBrowserTabsSource(
      {
        getWorkspaceSessionHostIds: () => [LOCAL_EXECUTION_HOST_ID],
        getWorkspaceSession: () => saved,
        onWorkspaceSessionWritten: () => () => {}
      },
      () => 'persist:profile'
    )

    const guest = createGuest(pageId, 102, url)
    await waitForBrowserPageReady(pageId, guest)
    guest.close({ waitForBeforeUnload: false })

    expect(listDiscardedBrowserTabs()).toEqual([])
  })
})
