import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { IpcMainInvokeEvent, Session } from 'electron'
import { PROXY_ENV_KEYS } from '../../../shared/network/network-proxy'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import type { Store } from '../../persistence/loading-store/store'

type BeforeRequestListener = (
  details: Electron.OnBeforeRequestListenerDetails,
  callback: (response: Electron.CallbackResponse) => void
) => void

type Deferred<T = void> = {
  promise: Promise<T>
  resolve: (value: T) => void
  reject: (reason?: unknown) => void
}

function createDeferred<T = void>(): Deferred<T> {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

type FakeProxySession = Session & {
  appliedConfigs: { mode?: string; proxyRules?: string; proxyBypassRules?: string }[]
  pendingSetProxy: Deferred[]
  whenProxyPending: () => Promise<void>
  hasBeforeRequestListener: () => boolean
  probeRequest: () => { settled: boolean; response: Electron.CallbackResponse | null }
}

function createFakeProxySession(): FakeProxySession {
  let beforeRequestListener: BeforeRequestListener | null = null
  const appliedConfigs: { mode?: string; proxyRules?: string; proxyBypassRules?: string }[] = []
  const pendingSetProxy: Deferred[] = []
  let proxyStarted = createDeferred()

  const fakeSession = {
    appliedConfigs,
    pendingSetProxy,
    whenProxyPending: () => (pendingSetProxy.length ? Promise.resolve() : proxyStarted.promise),
    hasBeforeRequestListener: () => beforeRequestListener !== null,
    probeRequest: () => {
      const result: { settled: boolean; response: Electron.CallbackResponse | null } = {
        settled: false,
        response: null
      }
      if (!beforeRequestListener) {
        result.settled = true
        result.response = {}
        return result
      }
      const details: Electron.OnBeforeRequestListenerDetails = {
        id: 1,
        url: 'https://example.com/',
        method: 'GET',
        referrer: '',
        timestamp: 0,
        resourceType: 'mainFrame',
        uploadData: []
      }
      beforeRequestListener(details, (response) => {
        result.settled = true
        result.response = response
      })
      return result
    },
    resolveProxy: vi.fn(async () => 'DIRECT'),
    setProxy: vi.fn((config: { mode?: string; proxyRules?: string; proxyBypassRules?: string }) => {
      appliedConfigs.push(config)
      const deferred = createDeferred()
      pendingSetProxy.push(deferred)
      proxyStarted.resolve()
      proxyStarted = createDeferred()
      return deferred.promise
    }),
    closeAllConnections: vi.fn(async () => {}),
    webRequest: {
      onBeforeRequest: vi.fn(
        (
          filterOrListener: Electron.WebRequestFilter | BeforeRequestListener | null,
          maybeListener?: BeforeRequestListener | null
        ) => {
          beforeRequestListener =
            typeof filterOrListener === 'function' || filterOrListener === null
              ? filterOrListener
              : (maybeListener ?? null)
        }
      )
    },
    extensions: {
      getAllExtensions: () => [],
      on: vi.fn(),
      off: vi.fn()
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal Electron Session test double implementing only the proxy and webRequest surface used by the barrier
  return fakeSession as unknown as FakeProxySession
}

type FakeStoreHarness = {
  store: Store
  onUpdateSettings: ((updates: Partial<GlobalSettings>) => void) | null
  notifiedUpdates: Partial<GlobalSettings>[]
}

function createFakeStore(initial: Partial<GlobalSettings> = {}): FakeStoreHarness {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: isolated settings fixture populates only the fields read by settings:set and proxy side effects
  let current = {
    httpProxyUrl: '',
    httpProxyBypassRules: '',
    ...initial
  } as GlobalSettings
  const listeners = new Set<
    (
      updates: Partial<GlobalSettings>,
      settings: GlobalSettings,
      originWebContentsId?: number
    ) => void
  >()
  const storeDouble = {
    getSettings: () => current,
    onSettingsChanged: (
      listener: (
        updates: Partial<GlobalSettings>,
        settings: GlobalSettings,
        originWebContentsId?: number
      ) => void
    ) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    updateSettings: (
      updates: Partial<GlobalSettings>,
      options: { notifyListeners?: boolean; originWebContentsId?: number } = {}
    ) => {
      current = { ...current, ...updates }
      harness.onUpdateSettings?.(updates)
      if (options.notifyListeners) {
        harness.notifiedUpdates.push(updates)
        for (const listener of listeners) {
          listener(updates, current, options.originWebContentsId)
        }
      }
      return current
    }
  }
  const harness: FakeStoreHarness = {
    onUpdateSettings: null,
    notifiedUpdates: [],
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal Store test double implementing only the settings methods invoked by settings IPC
    store: storeDouble as unknown as Store
  }
  return harness
}

async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 6; i += 1) {
    await Promise.resolve()
  }
}

describe('settings:set proxy transition barrier', () => {
  const ipcHandlers = new Map<string, (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown>()
  let defaultSession: FakeProxySession
  let browserSession: FakeProxySession
  let updaterSession: FakeProxySession
  let partitions: Map<string, FakeProxySession>

  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal IpcMainInvokeEvent test double providing event.sender.id
  const fakeEvent = { sender: { id: 42 } } as unknown as IpcMainInvokeEvent

  beforeEach(() => {
    vi.resetModules()
    for (const key of PROXY_ENV_KEYS) {
      vi.stubEnv(key, undefined)
    }
    ipcHandlers.clear()
    defaultSession = createFakeProxySession()
    browserSession = createFakeProxySession()
    updaterSession = createFakeProxySession()
    partitions = new Map([['persist:browser-profile-1', browserSession]])

    vi.doMock('electron', () => ({
      app: { isPackaged: false },
      BrowserWindow: { getAllWindows: () => [] },
      nativeTheme: { themeSource: 'system' },
      ipcMain: {
        handle: (
          channel: string,
          handler: (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown
        ) => {
          ipcHandlers.set(channel, handler)
        },
        on: vi.fn()
      },
      session: {
        defaultSession,
        fromPartition: (partition: string) => {
          const existing = partitions.get(partition)
          if (existing) {
            return existing
          }
          const created =
            partition === 'electron-updater' ? updaterSession : createFakeProxySession()
          partitions.set(partition, created)
          return created
        }
      }
    }))

    vi.doMock('./lazy-settings-import-and-app-icon-ipc', () => ({
      registerLazySettingsImportAndAppIconHandlers: vi.fn()
    }))
    vi.doMock('../../updater/updater-service-slot', () => ({
      applyAutomaticUpdatesSetting: vi.fn()
    }))
    vi.doMock('../../claude/agent-view/agent-view-service', () => ({
      getClaudeAgentViewService: () => ({ reconcile: vi.fn(async () => {}) })
    }))
    vi.doMock('../../telemetry/client', () => ({ track: vi.fn() }))
    vi.doMock('../../i18n/main-i18n', () => ({ setMainUiLanguage: vi.fn(async () => {}) }))
    vi.doMock('../../menu/register-app-menu', () => ({ rebuildAppMenu: vi.fn() }))
    vi.doMock('../../tray/system-tray', () => ({ rebuildSystemTrayMenu: vi.fn() }))
    vi.doMock('../../workspaces/creation/worktree-root-preparation', () => ({
      prepareLocalWorktreeRootsForRepos: vi.fn(async () => {})
    }))
    vi.doMock('../../workspaces/watchers/base-directory/worktree-base-directory-watcher', () => ({
      scheduleCurrentWorktreeBaseDirectoryWatcherSync: vi.fn()
    }))
  })

  afterEach(() => {
    vi.doUnmock('./settings-set-handler')
    vi.unstubAllEnvs()
    vi.restoreAllMocks()
  })

  async function expectProxyRequestsPending(...writes: Promise<unknown>[]): Promise<void> {
    // The handler is loaded lazily. Observe the actual requests, including any already queued,
    // and surface a rejected or prematurely completed settings write without polling.
    await Promise.race([
      ...writes,
      Promise.all(
        [defaultSession, browserSession, updaterSession].map((session) =>
          session.whenProxyPending()
        )
      )
    ])
    expect(defaultSession.pendingSetProxy).toHaveLength(1)
    expect(browserSession.pendingSetProxy).toHaveLength(1)
    expect(updaterSession.pendingSetProxy).toHaveLength(1)
  }

  async function setupRuntime(storeHarness: FakeStoreHarness, { activeUpdater = true } = {}) {
    const { setDefaultProxySessionResolver } =
      await import('../../network/electron-default-proxy-session')
    const { awaitProxySessionApplication, isProxySessionApplicationReady } =
      await import('../../network/proxy-settings')
    const { applyProxyToElectronUpdaterSession, prepareElectronUpdaterProxySession } =
      await import('../../updater/lifecycle/electron-updater-proxy-session')
    const { installElectronProxyRequestGuard } =
      await import('../../network/electron-proxy-request-guard')
    const { installBrowserSessionRequestGate } =
      await import('../../browser/sessions/requests/browser-session-request-gate')
    const { setLoadedBrowserSessionRegistry } =
      await import('../../browser/loaded-browser-singletons')
    const { registerSettingsHandlers } = await import('./settings')

    setDefaultProxySessionResolver(() => defaultSession)
    installElectronProxyRequestGuard(defaultSession)
    const profile = {
      id: 'profile-1',
      partition: 'persist:browser-profile-1',
      label: 'Default',
      scope: 'default' as const,
      source: null
    }
    setLoadedBrowserSessionRegistry({
      getProfile: (id) => (id === profile.id ? profile : null),
      listMaterializedProfiles: () => [profile]
    })
    installBrowserSessionRequestGate(browserSession)
    await applyProxyToElectronUpdaterSession(storeHarness.store.getSettings())
    if (activeUpdater) {
      expect(await awaitProxySessionApplication(prepareElectronUpdaterProxySession())).toBe(true)
    }
    registerSettingsHandlers(storeHarness.store)

    const setSettings = ipcHandlers.get('settings:set')
    expect(setSettings).toBeTypeOf('function')

    return {
      isProxySessionApplicationReady,
      prepareElectronUpdaterProxySession,
      invokeSettingsSet: (args: Partial<GlobalSettings>) =>
        Promise.resolve(setSettings!(fakeEvent, args))
    }
  }

  it('does not commit settings when the lazy handler import rejects, so a same-value retry applies', async () => {
    const storeHarness = createFakeStore()
    vi.doMock('./settings-set-handler', () => {
      throw new Error('simulated chunk load failure')
    })

    const { invokeSettingsSet } = await setupRuntime(storeHarness)
    const proxyUrl = 'http://proxy-retry.example:8080'

    await expect(invokeSettingsSet({ httpProxyUrl: proxyUrl })).rejects.toThrow()
    expect(storeHarness.store.getSettings().httpProxyUrl).toBe('')
    expect(storeHarness.notifiedUpdates).toHaveLength(0)

    vi.doUnmock('./settings-set-handler')

    const retryPromise = invokeSettingsSet({ httpProxyUrl: proxyUrl })
    await expectProxyRequestsPending(retryPromise)

    const defaultProbe = defaultSession.probeRequest()
    const browserProbe = browserSession.probeRequest()
    const updaterProbe = updaterSession.probeRequest()
    expect(defaultProbe.settled).toBe(false)
    expect(browserProbe.settled).toBe(false)
    expect(updaterProbe.settled).toBe(false)

    defaultSession.pendingSetProxy.shift()!.resolve()
    browserSession.pendingSetProxy.shift()!.resolve()
    updaterSession.pendingSetProxy.shift()!.resolve()
    await retryPromise
    await flushMicrotasks()

    expect(storeHarness.store.getSettings().httpProxyUrl).toBe(proxyUrl)
    expect(defaultProbe.settled).toBe(true)
    expect(browserProbe.settled).toBe(true)
    expect(updaterProbe.settled).toBe(true)
    expect(defaultSession.appliedConfigs.at(-1)?.proxyRules).toBe(proxyUrl)
    expect(browserSession.appliedConfigs.at(-1)?.proxyRules).toBe(proxyUrl)
    expect(updaterSession.appliedConfigs.at(-1)?.proxyRules).toBe(proxyUrl)
  })

  it('keeps concurrent requests held across overlapping proxy transitions until the newest policy settles', async () => {
    const storeHarness = createFakeStore()
    const { invokeSettingsSet } = await setupRuntime(storeHarness)

    const first = invokeSettingsSet({ httpProxyUrl: 'http://proxy-1.example:8080' })
    const second = invokeSettingsSet({ httpProxyUrl: 'http://proxy-2.example:8080' })
    await expectProxyRequestsPending(first, second)

    const defaultProbe = defaultSession.probeRequest()
    const browserProbe = browserSession.probeRequest()
    const updaterProbe = updaterSession.probeRequest()
    expect(defaultProbe.settled).toBe(false)
    expect(browserProbe.settled).toBe(false)
    expect(updaterProbe.settled).toBe(false)

    // Complete proxy-1 while proxy-2 is still pending on each session's queue.
    defaultSession.pendingSetProxy.shift()!.resolve()
    browserSession.pendingSetProxy.shift()!.resolve()
    updaterSession.pendingSetProxy.shift()!.resolve()
    await first
    await expectProxyRequestsPending(second)

    expect(defaultProbe.settled).toBe(false)
    expect(browserProbe.settled).toBe(false)
    expect(updaterProbe.settled).toBe(false)

    // Complete proxy-2; all held requests are now admitted under the newest policy.
    defaultSession.pendingSetProxy.shift()!.resolve()
    browserSession.pendingSetProxy.shift()!.resolve()
    updaterSession.pendingSetProxy.shift()!.resolve()
    await second
    await flushMicrotasks()

    expect(defaultProbe.settled).toBe(true)
    expect(defaultProbe.response).toEqual({})
    expect(browserProbe.settled).toBe(true)
    expect(browserProbe.response).toEqual({})
    expect(updaterProbe.settled).toBe(true)
    expect(updaterProbe.response).toEqual({})
    expect(defaultSession.appliedConfigs.map((c) => c.proxyRules)).toEqual([
      'http://proxy-1.example:8080',
      'http://proxy-2.example:8080'
    ])
    expect(browserSession.appliedConfigs.map((c) => c.proxyRules)).toEqual([
      'http://proxy-1.example:8080',
      'http://proxy-2.example:8080'
    ])
    expect(updaterSession.appliedConfigs.map((c) => c.proxyRules)).toEqual([
      'http://proxy-1.example:8080',
      'http://proxy-2.example:8080'
    ])
  })
})
