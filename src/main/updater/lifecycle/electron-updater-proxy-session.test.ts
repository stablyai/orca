import { EventEmitter } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

type RequestGuard = (
  details: { url: string },
  answer: (response: { cancel?: boolean }) => void
) => void

let userData: string | undefined
const fromPartition = vi.fn()
const updater = Object.assign(new EventEmitter(), {
  setFeedURL: () => {},
  checkForUpdates: vi.fn<() => Promise<null>>()
})

vi.mock('electron', () => ({
  app: { isPackaged: true, getVersion: () => '1.4.307' },
  session: { fromPartition }
}))
vi.mock('../electron-updater-loader', () => ({ loadElectronAutoUpdater: () => updater }))
vi.mock('../releases/updater-prerelease-feed', () => ({
  fetchNewerReleaseTagsWithReadiness: async () => ({ state: 'ready', tags: ['v1.4.308'] })
}))
vi.mock('../../persistence/loading-store/user-data-path', () => ({
  getCanonicalUserDataPath: () => userData
}))
vi.mock('../../startup/main-process-state', () => ({
  mainProcessState: {
    initialProxyApplicationReady: Promise.resolve(),
    nativeSettings: {
      getSettings: () => ({ httpProxyUrl: 'http://startup.test' }),
      getUI: () => ({})
    }
  }
}))
vi.mock('../windows-bridge-onehop/finishing-window', () => ({
  createFinishingUpdateWindow: vi.fn()
}))
vi.mock('../updater-lifecycle-diagnostics', () => ({ recordUpdaterLifecycle: () => {} }))

// Warm the updater graph after mock setup so the first proxy race doesn't time its cold import.
await import('./updater-setup')

beforeEach(() => {
  vi.resetModules()
  vi.useFakeTimers()
  fromPartition.mockReset()
  updater.checkForUpdates.mockReset()
})
afterEach(async () => {
  vi.restoreAllMocks()
  vi.useRealTimers()
  if (userData) {
    await rm(userData, { recursive: true, force: true })
    userData = undefined
  }
})

it('refuses an unseeded launch and retries the configured policy after a failed application', async () => {
  const { applyProxyToElectronUpdaterSession, prepareElectronUpdaterProxySession } =
    await import('./electron-updater-proxy-session')
  let guard: RequestGuard
  let failing = true
  let route = 'direct'
  fromPartition.mockReturnValue({
    webRequest: {
      onBeforeRequest: (listener: RequestGuard) => {
        guard = listener
      }
    },
    setProxy: async ({ proxyRules }: { proxyRules: string }) => {
      if (failing) {
        throw new Error('Proxy unavailable')
      }
      route = proxyRules
    }
  })
  const request = (): Promise<string> =>
    new Promise((resolve) =>
      guard({ url: 'https://updates.test/' }, ({ cancel }) => resolve(cancel ? 'blocked' : route))
    )

  expect(() => prepareElectronUpdaterProxySession()).toThrow()
  expect(fromPartition).not.toHaveBeenCalled()
  await applyProxyToElectronUpdaterSession({ httpProxyUrl: 'http://configured.test:8080' })
  prepareElectronUpdaterProxySession()
  const first = request()
  await vi.runAllTimersAsync()
  expect(await first).toBe('blocked')
  expect(await request()).toBe('blocked')

  failing = false
  prepareElectronUpdaterProxySession()
  expect(await request()).toBe('http://configured.test:8080')
})

it.each(['darwin', 'linux', 'win32', 'windows-bridge'] as const)(
  'holds the first %s update request through a racing proxy change',
  async (target) => {
    if (target !== 'windows-bridge') {
      vi.spyOn(process, 'platform', 'get').mockReturnValue(target)
    }
    const { applyProxyToElectronUpdaterSession, handleElectronUpdaterProxyLogin } =
      await import('./electron-updater-proxy-session')
    const started = Promise.withResolvers<void>()
    const applying = Promise.withResolvers<void>()
    let guard: RequestGuard
    const routes: string[] = []
    const policies: string[] = []
    fromPartition.mockReturnValue({
      webRequest: {
        onBeforeRequest: (listener: RequestGuard) => {
          guard = listener
        }
      },
      setProxy: async ({ proxyRules }: { proxyRules: string }) => {
        if (policies.length === 0) {
          started.resolve()
          await applying.promise
        }
        policies.push(proxyRules)
      }
    })
    const request = (): void =>
      guard({ url: 'https://updates.test/' }, ({ cancel }) => {
        routes.push(cancel ? 'blocked' : (policies.at(-1) ?? 'direct'))
      })
    updater.checkForUpdates.mockImplementationOnce(async () => {
      request()
      return null
    })

    let bridge: Promise<'installing' | 'continue'> | undefined
    if (target === 'windows-bridge') {
      userData = await mkdtemp(join(tmpdir(), 'orca-updater-'))
      vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
      const { runWindowsBridgeOneHopStartup } = await import('../windows-bridge-onehop/startup')
      bridge = runWindowsBridgeOneHopStartup('1.4.306')
    } else {
      await applyProxyToElectronUpdaterSession({ httpProxyUrl: 'http://old.test' })
      await applyProxyToElectronUpdaterSession({ httpProxyUrl: 'http://first.test' })
      expect(fromPartition).not.toHaveBeenCalled()
      const { UpdaterSetup } = await import('./updater-setup')
      new UpdaterSetup().checkForUpdatesFromMenu()
    }
    await started.promise
    if (bridge) {
      expect(updater.checkForUpdates).not.toHaveBeenCalled()
    }
    expect(fromPartition).toHaveBeenCalledExactlyOnceWith('electron-updater', { cache: false })
    expect(routes).toEqual([])

    const changed = applyProxyToElectronUpdaterSession({
      httpProxyUrl: 'http://user:pass@latest.test:8080'
    })
    applying.resolve()
    await changed
    await bridge
    expect(policies).toEqual([
      target === 'windows-bridge' ? 'http://startup.test' : 'http://first.test',
      'http://latest.test:8080'
    ])
    expect(routes).toEqual(['http://latest.test:8080'])
    const login = vi.fn()
    handleElectronUpdaterProxyLogin(
      { isProxy: true, host: 'latest.test', port: 8080, scheme: 'basic', realm: '' },
      login
    )
    expect(login).toHaveBeenCalledWith('user', 'pass')

    const next = applyProxyToElectronUpdaterSession({ httpProxyUrl: 'http://next.test' })
    request()
    expect(routes).toEqual(['http://latest.test:8080'])
    await next
    expect(routes).toEqual(['http://latest.test:8080', 'http://next.test'])
  }
)
