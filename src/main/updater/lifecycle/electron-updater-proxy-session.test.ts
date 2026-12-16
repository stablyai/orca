import { EventEmitter } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

type RequestGuard = (details: object, answer: (response: { cancel?: boolean }) => void) => void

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

it.each(['darwin', 'linux', 'win32', 'windows-bridge'] as const)(
  'holds the first %s update request through a racing proxy change',
  async (target) => {
    if (target !== 'windows-bridge') {
      vi.spyOn(process, 'platform', 'get').mockReturnValue(target)
    }
    const { applyProxyToElectronUpdaterSession, handleElectronUpdaterProxyLogin } =
      await import('./electron-updater-proxy-session')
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
          await applying.promise
        }
        policies.push(proxyRules)
      }
    })
    const request = (): void =>
      guard({}, ({ cancel }) => {
        routes.push(cancel ? 'blocked' : (policies.at(-1) ?? 'direct'))
      })
    updater.checkForUpdates.mockImplementationOnce(async () => {
      request()
      return null
    })

    if (target === 'windows-bridge') {
      userData = await mkdtemp(join(tmpdir(), 'orca-updater-'))
      vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
      const { runWindowsBridgeOneHopStartup } = await import('../windows-bridge-onehop/startup')
      await runWindowsBridgeOneHopStartup('1.4.306')
    } else {
      await applyProxyToElectronUpdaterSession({ httpProxyUrl: 'http://old.test' })
      await applyProxyToElectronUpdaterSession({ httpProxyUrl: 'http://first.test' })
      expect(fromPartition).not.toHaveBeenCalled()
      const { UpdaterSetup } = await import('./updater-setup')
      new UpdaterSetup().checkForUpdatesFromMenu()
    }
    await vi.advanceTimersByTimeAsync(0)
    expect(fromPartition).toHaveBeenCalledExactlyOnceWith('electron-updater', { cache: false })
    expect(routes).toEqual([])

    const changed = applyProxyToElectronUpdaterSession({
      httpProxyUrl: 'http://user:pass@latest.test:8080'
    })
    applying.resolve()
    await changed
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
