import { EventEmitter } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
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
  hasBeforeRequestListener: () => boolean
  probeRequest: () => { settled: boolean; response: Electron.CallbackResponse | null }
}

function createFakeProxySession(): FakeProxySession {
  let beforeRequestListener: BeforeRequestListener | null = null
  const appliedConfigs: { mode?: string; proxyRules?: string; proxyBypassRules?: string }[] = []
  const pendingSetProxy: Deferred[] = []

  const fakeSession = {
    appliedConfigs,
    pendingSetProxy,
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
      return deferred.promise
    }),
    closeAllConnections: vi.fn(async () => {}),
    setPermissionRequestHandler: vi.fn(),
    setPermissionCheckHandler: vi.fn(),
    clearStorageData: vi.fn(async () => {}),
    clearCache: vi.fn(async () => {}),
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
  let exportSession: FakeProxySession | null
  let exportTempDir: string | null
  let onExportLoadFile: (() => Promise<void>) | null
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
    exportSession = null
    exportTempDir = null
    onExportLoadFile = null
    partitions = new Map([['persist:browser-profile-1', browserSession]])

    class MockBrowserWindow {
      static getAllWindows = () => []
      private destroyed = false
      private readonly emitter = new EventEmitter()
      readonly webContents: {
        isDestroyed: () => boolean
        session: FakeProxySession
        setWindowOpenHandler: ReturnType<typeof vi.fn>
        on: (event: string, listener: (...args: unknown[]) => void) => void
        once: (event: string, listener: (...args: unknown[]) => void) => void
        off: (event: string, listener: (...args: unknown[]) => void) => void
        removeListener: (event: string, listener: (...args: unknown[]) => void) => void
        mainFrame: { executeJavaScript: () => Promise<void> }
        printToPDF: () => Promise<Buffer>
      }

      constructor(options?: { webPreferences?: { partition?: string } }) {
        const partition = options?.webPreferences?.partition
        const winSession = partition ? createFakeProxySession() : defaultSession
        if (partition?.startsWith('orca-export-')) {
          exportSession = winSession
        }
        this.webContents = {
          isDestroyed: () => this.destroyed,
          session: winSession,
          setWindowOpenHandler: vi.fn(),
          on: (event, listener) => {
            this.emitter.on(event, listener)
          },
          once: (event, listener) => {
            this.emitter.once(event, listener)
          },
          off: (event, listener) => {
            this.emitter.off(event, listener)
          },
          removeListener: (event, listener) => {
            this.emitter.removeListener(event, listener)
          },
          mainFrame: { executeJavaScript: async () => undefined },
          printToPDF: async () => Buffer.from('%PDF-1.4')
        }
      }

      loadFile = async (): Promise<void> => {
        await onExportLoadFile?.()
        this.emitter.emit('did-finish-load')
      }

      isDestroyed = (): boolean => this.destroyed
      destroy = (): void => {
        this.destroyed = true
      }
    }

    vi.doMock('electron', () => ({
      app: { isPackaged: false, getPath: () => exportTempDir ?? tmpdir() },
      BrowserWindow: MockBrowserWindow,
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
    vi.doMock('../worktrees/creation/worktree-base-directory-watcher', () => ({
      scheduleCurrentWorktreeBaseDirectoryWatcherSync: vi.fn()
    }))
  })

  afterEach(async () => {
    vi.doUnmock('./settings-set-handler')
    vi.unstubAllEnvs()
    vi.restoreAllMocks()
    if (exportTempDir) {
      await rm(exportTempDir, { recursive: true, force: true })
      exportTempDir = null
    }
  })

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

  it('keeps an unused updater lazy and guards its first request with the edited policy', async () => {
    const storeHarness = createFakeStore()
    const { invokeSettingsSet, prepareElectronUpdaterProxySession } = await setupRuntime(
      storeHarness,
      { activeUpdater: false }
    )
    const committed = createDeferred()
    storeHarness.onUpdateSettings = () => committed.resolve()
    const proxyUrl = 'http://proxy-edited.example:8080'
    const change = invokeSettingsSet({ httpProxyUrl: proxyUrl })
    // The cold settings handler import can outlast waitFor on a busy host.
    await committed.promise
    await vi.waitFor(() => {
      expect(defaultSession.pendingSetProxy).toHaveLength(1)
      expect(browserSession.pendingSetProxy).toHaveLength(1)
    })
    defaultSession.pendingSetProxy.shift()!.resolve()
    browserSession.pendingSetProxy.shift()!.resolve()
    await change
    expect(partitions.has('electron-updater')).toBe(false)

    prepareElectronUpdaterProxySession()
    const probe = updaterSession.probeRequest()
    expect(probe.settled).toBe(false)
    await vi.waitFor(() => expect(updaterSession.pendingSetProxy).toHaveLength(1))
    expect(updaterSession.appliedConfigs[0]?.proxyRules).toBe(proxyUrl)
    updaterSession.pendingSetProxy.shift()!.resolve()
    await vi.waitFor(() => expect(probe.response).toEqual({}))
  })

  it('activates all session request barriers before yielding on both cold and cached imports', async () => {
    const storeHarness = createFakeStore()
    const { isProxySessionApplicationReady, invokeSettingsSet } = await setupRuntime(storeHarness)

    for (const proxyUrl of ['http://proxy-cold.example:8080', 'http://proxy-cached.example:8080']) {
      const snapshotReady = createDeferred<{
        defaultReady: boolean
        browserReady: boolean
        updaterReady: boolean
        browserGateListening: boolean
        defaultProbe: { settled: boolean; response: Electron.CallbackResponse | null }
        browserProbe: { settled: boolean; response: Electron.CallbackResponse | null }
        updaterProbe: { settled: boolean; response: Electron.CallbackResponse | null }
      }>()

      storeHarness.onUpdateSettings = () => {
        queueMicrotask(() => {
          snapshotReady.resolve({
            defaultReady: isProxySessionApplicationReady(defaultSession),
            browserReady: isProxySessionApplicationReady(browserSession),
            updaterReady: isProxySessionApplicationReady(updaterSession),
            browserGateListening: browserSession.hasBeforeRequestListener(),
            defaultProbe: defaultSession.probeRequest(),
            browserProbe: browserSession.probeRequest(),
            updaterProbe: updaterSession.probeRequest()
          })
        })
      }

      const setPromise = invokeSettingsSet({ httpProxyUrl: proxyUrl })
      const snapshot = await snapshotReady.promise

      expect(snapshot.defaultReady).toBe(false)
      expect(snapshot.browserReady).toBe(false)
      expect(snapshot.updaterReady).toBe(false)
      expect(snapshot.browserGateListening).toBe(true)
      expect(snapshot.defaultProbe.settled).toBe(false)
      expect(snapshot.browserProbe.settled).toBe(false)
      expect(snapshot.updaterProbe.settled).toBe(false)

      await vi.waitFor(() => {
        expect(defaultSession.pendingSetProxy).toHaveLength(1)
        expect(browserSession.pendingSetProxy).toHaveLength(1)
        expect(updaterSession.pendingSetProxy).toHaveLength(1)
      })
      defaultSession.pendingSetProxy.shift()!.resolve()
      browserSession.pendingSetProxy.shift()!.resolve()
      updaterSession.pendingSetProxy.shift()!.resolve()
      await setPromise
      await flushMicrotasks()

      expect(snapshot.defaultProbe.settled).toBe(true)
      expect(snapshot.defaultProbe.response).toEqual({})
      expect(snapshot.browserProbe.settled).toBe(true)
      expect(snapshot.browserProbe.response).toEqual({})
      expect(snapshot.updaterProbe.settled).toBe(true)
      expect(snapshot.updaterProbe.response).toEqual({})
      expect(browserSession.hasBeforeRequestListener()).toBe(false)
      expect(defaultSession.appliedConfigs.at(-1)?.proxyRules).toBe(proxyUrl)
      expect(browserSession.appliedConfigs.at(-1)?.proxyRules).toBe(proxyUrl)
      expect(updaterSession.appliedConfigs.at(-1)?.proxyRules).toBe(proxyUrl)
    }
  })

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
    await vi.waitFor(() => {
      expect(defaultSession.pendingSetProxy).toHaveLength(1)
      expect(browserSession.pendingSetProxy).toHaveLength(1)
      expect(updaterSession.pendingSetProxy).toHaveLength(1)
    })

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
    await vi.waitFor(() => {
      expect(defaultSession.pendingSetProxy).toHaveLength(1)
      expect(browserSession.pendingSetProxy).toHaveLength(1)
      expect(updaterSession.pendingSetProxy).toHaveLength(1)
    })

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
    await vi.waitFor(() => {
      expect(defaultSession.pendingSetProxy).toHaveLength(1)
      expect(browserSession.pendingSetProxy).toHaveLength(1)
      expect(updaterSession.pendingSetProxy).toHaveLength(1)
    })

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

  it('activates the request barrier on an active PDF export session during settings:set', async () => {
    exportTempDir = await mkdtemp(join(tmpdir(), 'orca-export-barrier-test-'))
    const storeHarness = createFakeStore()
    const { isProxySessionApplicationReady, invokeSettingsSet } = await setupRuntime(storeHarness)
    const { setNetworkProxySettingsSource } =
      await import('../../browser/network/execution-routes/browser-network-proxy-settings-source')
    const { htmlToPdf } = await import('../../lib/html-to-pdf')
    setNetworkProxySettingsSource(() => storeHarness.store.getSettings())

    const loadEntered = createDeferred()
    const finishExport = createDeferred()
    onExportLoadFile = async () => {
      loadEntered.resolve()
      await finishExport.promise
    }

    const exportPromise = htmlToPdf('<h1>PDF export</h1>')
    await loadEntered.promise
    const liveExportSession = exportSession
    expect(liveExportSession).not.toBeNull()
    if (!liveExportSession) {
      throw new Error('Expected live PDF export session')
    }

    const proxyUrl = 'http://proxy-export.example:8080'
    const snapshotReady = createDeferred<{
      exportReady: boolean
      exportProbe: { settled: boolean; response: Electron.CallbackResponse | null }
    }>()
    storeHarness.onUpdateSettings = () => {
      queueMicrotask(() => {
        snapshotReady.resolve({
          exportReady: isProxySessionApplicationReady(liveExportSession),
          exportProbe: liveExportSession.probeRequest()
        })
      })
    }

    const setPromise = invokeSettingsSet({ httpProxyUrl: proxyUrl })
    const snapshot = await snapshotReady.promise
    expect(snapshot.exportReady).toBe(false)
    expect(snapshot.exportProbe.settled).toBe(false)

    await vi.waitFor(() => {
      expect(defaultSession.pendingSetProxy).toHaveLength(1)
      expect(browserSession.pendingSetProxy).toHaveLength(1)
      expect(updaterSession.pendingSetProxy).toHaveLength(1)
      expect(liveExportSession.pendingSetProxy).toHaveLength(1)
    })
    defaultSession.pendingSetProxy.shift()!.resolve()
    browserSession.pendingSetProxy.shift()!.resolve()
    updaterSession.pendingSetProxy.shift()!.resolve()
    liveExportSession.pendingSetProxy.shift()!.resolve()
    await setPromise
    await flushMicrotasks()

    expect(snapshot.exportProbe).toEqual({ settled: true, response: {} })
    expect(liveExportSession.appliedConfigs.at(-1)?.proxyRules).toBe(proxyUrl)

    finishExport.resolve()
    await vi.waitFor(() => expect(liveExportSession.pendingSetProxy).toHaveLength(1))
    liveExportSession.pendingSetProxy.shift()!.resolve()
    await exportPromise
    setNetworkProxySettingsSource(null)
  })
})
