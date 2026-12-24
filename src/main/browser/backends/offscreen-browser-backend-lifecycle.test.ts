import { EventEmitter } from 'node:events'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type * as ExtensionPageStart from '../extensions/profile-sessions/browser-extension-page-start'
import { BrowserSessionLazyInitializer } from '../sessions/profiles/browser-session-lazy-init'
import { BrowserSessionProfileMap } from '../sessions/profiles/browser-session-profile-map'
import { OffscreenPageIdleClock, probeOffscreenPageIdleFree } from './offscreen-page-idle-freeing'
import { installBrowserGuestUnloadPolicy } from '../guest-lifecycle/navigation/browser-guest-unload-policy'

const mocks = vi.hoisted(() => {
  const state: { extensionsReady: Promise<void> | null } = { extensionsReady: null }
  return Object.assign(state, {
    windows: new Array<MockBrowserWindow>(),
    BrowserWindow: vi.fn(),
    finishLoads: true,
    failLoads: false,
    loadedUrls: new Array<string>()
  })
})

class MockDebugger extends EventEmitter {
  attached = false

  isAttached(): boolean {
    return this.attached
  }

  detach(): void {
    this.attached = false
    this.emit('detach', {}, 'target closed')
  }
}

class MockWebContents extends EventEmitter {
  readonly id: number
  readonly debugger = new MockDebugger()
  url = ''
  title = ''
  destroyed = false

  constructor(id: number) {
    super()
    this.id = id
  }

  getURL(): string {
    return this.url
  }

  getTitle(): string {
    return this.title
  }

  stopPainting(): void {}
  setFrameRate(): void {}
  isDestroyed(): boolean {
    return this.destroyed
  }

  loadURL(url: string): Promise<void> {
    mocks.loadedUrls.push(url)
    if (mocks.failLoads) {
      queueMicrotask(() => this.emit('did-fail-load', {}, -105, 'ERR_NAME_NOT_RESOLVED', url, true))
    } else if (mocks.finishLoads) {
      queueMicrotask(() => this.emit('did-finish-load'))
    }
    return Promise.resolve()
  }
}

class MockBrowserWindow {
  readonly webContents: MockWebContents
  private destroyed = false

  constructor() {
    this.webContents = new MockWebContents(mocks.windows.length + 1)
    mocks.windows.push(this)
  }

  isDestroyed(): boolean {
    return this.destroyed
  }

  destroy(): void {
    this.destroyed = true
    this.webContents.destroyed = true
    this.webContents.emit('destroyed')
  }
}

vi.mock('electron', () => ({ BrowserWindow: mocks.BrowserWindow }))
vi.mock('../guest-lifecycle/manager/registration/browser-guest-discard-protection', () => ({
  readBrowserGuestDiscardAdmission: () => ({ protection: 'discardable' }),
  refreshBrowserGuestDiscardProtection: async () => true,
  noteBrowserGuestFormData: () => {}
}))
vi.mock('../sessions/partition-policies/browser-session-partition-policies', () => ({}))
vi.mock('../sessions/profiles/browser-session-registry', () => ({
  browserSessionRegistry: {
    getDefaultProfile: vi.fn(() => ({ id: 'default', partition: 'persist:orca-browser' })),
    getDefaultNewTabProfile: vi.fn(() => ({ id: 'default', partition: 'persist:orca-browser' })),
    getProfile: vi.fn((id: string) => ({
      id,
      partition: id === 'default' ? 'persist:orca-browser' : `persist:orca-browser-${id}`
    })),
    attachExtensions: vi.fn(),
    beginCookieClear: vi.fn(),
    pendingCookieClear: vi.fn(),
    needsSessionInitialization: vi.fn(),
    ensureSessionInitialized: vi.fn()
  }
}))
vi.mock('../extensions/profile-sessions/browser-extension-page-start', async (importActual) => ({
  ...(await importActual<typeof ExtensionPageStart>()),
  whenBrowserExtensionsStartFor: () => mocks.extensionsReady
}))

import { OffscreenBrowserBackend } from './offscreen-browser-backend'
import { browserSessionRegistry } from '../sessions/profiles/browser-session-registry'

describe('OffscreenBrowserBackend lifecycle', () => {
  beforeEach(() => {
    const sessions = new BrowserSessionLazyInitializer(new BrowserSessionProfileMap())
    sessions.markCreated('persist:orca-browser')
    sessions.markCreated('persist:orca-browser-work')
    vi.mocked(browserSessionRegistry.beginCookieClear).mockImplementation(
      sessions.beginCookieClear.bind(sessions)
    )
    vi.mocked(browserSessionRegistry.pendingCookieClear).mockImplementation(
      sessions.pendingCookieClear.bind(sessions)
    )
    vi.mocked(browserSessionRegistry.needsSessionInitialization).mockImplementation(
      sessions.needsInitialization.bind(sessions)
    )
    vi.mocked(browserSessionRegistry.ensureSessionInitialized).mockImplementation(
      sessions.ensureInitialized.bind(sessions)
    )
    mocks.windows.length = 0
    mocks.finishLoads = true
    mocks.failLoads = false
    mocks.loadedUrls.length = 0
    mocks.extensionsReady = null
    mocks.BrowserWindow.mockImplementation(function BrowserWindowMock(this: {
      webContents: MockWebContents
      isDestroyed: () => boolean
      destroy: () => void
    }) {
      const window = new MockBrowserWindow()
      this.webContents = window.webContents
      this.isDestroyed = window.isDestroyed.bind(window)
      this.destroy = window.destroy.bind(window)
    })
  })

  it('keeps a stalled unload idle after a late refusal until navigation', async () => {
    vi.useFakeTimers()
    const win = new MockBrowserWindow()
    const events = win.webContents
    const closing = Promise.withResolvers<void>()
    Object.assign(events, {
      close: () => closing.resolve(),
      navigationHistory: {
        getAllEntries: () => [{ url: 'https://example.com/', title: '' }],
        getEntryAtIndex: () => ({ pageState: 'BAAAACgAAAA=' }),
        getActiveIndex: () => 0
      }
    })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal offscreen window with a pending native close.
    const browserWindow = win as unknown as Electron.BrowserWindow
    const uninstall = installBrowserGuestUnloadPolicy(browserWindow.webContents)
    const clock = new OffscreenPageIdleClock(() => 100)
    const browserPageId = 'offscreen-page'
    const onIdle = (): void =>
      probeOffscreenPageIdleFree({
        browserPageId,
        worktreeId: 'wt',
        win: browserWindow,
        onIdle,
        isCurrent: () => true,
        isEnabled: () => true,
        isSaved: () => true,
        browserManager: { isAgentUsingPage: () => false, getPopupPages: () => [] },
        bridge: null,
        freedPages: new Map(),
        unloadProbes: new Map(),
        idleClock: clock,
        releasePage: () => {}
      })
    try {
      clock.track(browserPageId, browserWindow.webContents, onIdle)
      vi.advanceTimersByTime(100)
      await closing.promise
      events.emit('unresponsive')
      await vi.advanceTimersByTimeAsync(0)
      expect(clock.isWaiting(browserPageId)).toBe(false)
      const reply = new Event('-before-unload-fired', { cancelable: true })
      events.emit(reply.type, reply, false)
      events.emit('responsive')
      expect(reply.defaultPrevented).toBe(true)
      expect(clock.isWaiting(browserPageId)).toBe(false)
      events.emit('did-navigate')
      expect(clock.isWaiting(browserPageId)).toBe(true)
    } finally {
      clock.untrack(browserPageId)
      uninstall()
      vi.useRealTimers()
    }
  })

  it('publishes safe page metadata while the offscreen guest retains its native URL', async () => {
    const onPageNavigated = vi.fn()
    const browserManager = {
      registerOffscreenGuest: () => true,
      unregisterGuest: () => {}
    }
    const backend = new OffscreenBrowserBackend(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: this fixture supplies the two manager methods used by create/close.
      browserManager as never,
      { onPageNavigated }
    )
    await backend.createTab({ browserPageId: 'private-page', url: 'about:blank', worktreeId: 'wt' })
    const guest = mocks.windows[0].webContents
    guest.url = 'https://kagi.com/search?token=offscreen-secret&q=one'
    guest.title = guest.url
    guest.emit('did-stop-loading')
    expect(onPageNavigated).toHaveBeenLastCalledWith({
      worktreeId: 'wt',
      pageId: 'private-page',
      url: 'https://kagi.com/search?q=one',
      title: 'https://kagi.com/search?q=one'
    })
    expect(guest.getURL()).toBe('https://kagi.com/search?token=offscreen-secret&q=one')
    await backend.destroyAll()
  })

  it('leaves the page id reusable after failed setup and keeps the original guest on a failed switch', async () => {
    const browserManager = {
      registerOffscreenGuest: () => true,
      unregisterGuest: () => {},
      getWorktreeIdForTab: () => 'wt'
    }
    const backend = new OffscreenBrowserBackend(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the guest lifecycle methods are used here.
      browserManager as never
    )
    const tab = { browserPageId: 'setup', url: 'https://example.com/' }
    const setup = Promise.withResolvers<boolean>()
    vi.mocked(browserSessionRegistry.attachExtensions).mockReturnValueOnce(setup.promise)
    const create = backend.createTab(tab)
    const joined = backend.createTab(tab)
    expect(backend.ownsTab('setup')).toBe(false)
    setup.reject(new Error('extension setup failed'))
    await expect(Promise.all([create, joined])).rejects.toThrow('extension setup failed')
    expect(mocks.windows).toHaveLength(0)

    await backend.createTab(tab)
    const original = backend.getWebContentsId('setup')
    mocks.extensionsReady = Promise.reject(new Error('extension startup failed'))
    await expect(backend.setTabProfile('setup', 'work')).rejects.toThrow('extension startup failed')
    expect(backend.getWebContentsId('setup')).toBe(original)
    await backend.destroyAll()
  })

  it('holds creation and profile handoff across cookie clears and releases a cancelled create', async () => {
    const browserManager = {
      registerOffscreenGuest: () => true,
      unregisterGuest: () => {},
      getWorktreeIdForTab: () => 'wt'
    }
    const backend = new OffscreenBrowserBackend(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the guest lifecycle methods are used here.
      browserManager as never
    )
    const tab = { browserPageId: 'held', url: 'https://example.com/' }
    const release = browserSessionRegistry.beginCookieClear('persist:orca-browser')
    const create = backend.createTab(tab)
    const cancelled = backend.createTab({ ...tab, browserPageId: 'cancelled' })
    const closed = expect(cancelled).rejects.toThrow('was closed')
    await backend.closeTab('cancelled')
    await closed
    expect(mocks.windows).toHaveLength(0)
    release?.()
    await create
    expect(backend.getWebContentsId('held')).toBe(1)

    const startup = Promise.withResolvers<void>()
    mocks.extensionsReady = startup.promise
    const switching = backend.setTabProfile('held', 'work')
    const releaseSwitch = browserSessionRegistry.beginCookieClear('persist:orca-browser-work')
    startup.resolve()
    await new Promise<void>((resolve) => setImmediate(resolve))
    expect(backend.getWebContentsId('held')).toBe(1)
    const restarted = Promise.withResolvers<void>()
    vi.mocked(browserSessionRegistry.attachExtensions).mockImplementationOnce(async () => {
      mocks.extensionsReady = restarted.promise
      return true
    })
    releaseSwitch?.()
    await new Promise<void>((resolve) => setImmediate(resolve))
    expect(backend.getWebContentsId('held')).toBe(1)
    restarted.resolve()
    await switching
    expect(backend.getWebContentsId('held')).toBe(2)
    await backend.destroyAll()
  })

  it('destroys a guest closed after registration but before create settles', async () => {
    const registered = Promise.withResolvers<void>()
    const browserManager = {
      registerOffscreenGuest: () => {
        registered.resolve()
        return true
      },
      unregisterGuest: () => {}
    }
    const backend = new OffscreenBrowserBackend(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only guest registration and removal are used.
      browserManager as never
    )
    const create = backend.createTab({ browserPageId: 'closing', url: 'about:blank' })
    await registered.promise
    await backend.closeTab('closing')
    await create
    expect(backend.ownsTab('closing')).toBe(false)
    expect(mocks.windows[0].isDestroyed()).toBe(true)
  })

  it('keeps the submitted address only until the first load settles', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    mocks.finishLoads = false
    const browserManager = {
      registerOffscreenGuest: () => true,
      unregisterGuest: () => {},
      getWorktreeIdForTab: () => 'wt'
    }
    const backend = new OffscreenBrowserBackend(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: this fixture supplies the manager methods used by create, switch and close.
      browserManager as never
    )
    const privateUrl = 'https://kagi.com/search?token=offscreen-secret&q=one'
    await backend.createTab({ browserPageId: 'private-page', url: privateUrl, worktreeId: 'wt' })

    // Switched before the first load committed: the new page opens the same address.
    mocks.loadedUrls.length = 0
    mocks.failLoads = true
    await backend.setTabProfile('private-page', 'work')
    expect(mocks.loadedUrls).toEqual([privateUrl])

    // That load failed with no committed URL; once it settles, a later switch must not resend the bearer.
    await new Promise((resolve) => setTimeout(resolve, 0))
    mocks.loadedUrls.length = 0
    await backend.setTabProfile('private-page', 'default')
    await vi.waitFor(() => expect(mocks.loadedUrls).toEqual(['https://kagi.com/search?q=one']))
    await backend.destroyAll()
    warn.mockRestore()
  })
})
