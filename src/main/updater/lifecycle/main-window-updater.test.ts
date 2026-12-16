import { EventEmitter } from 'node:events'
import { tmpdir } from 'node:os'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BrowserWindow } from 'electron'
import { createDetachedNativeSettingsProjection } from '../../core-desktop/native-settings-projection'

const loadUpdaterService = vi.fn<() => Promise<unknown>>(() => new Promise<never>(() => {}))
const electronApp = Object.assign(new EventEmitter(), { getVersion: () => '1.0.0' })

const fromPartition = vi.fn()
vi.mock('electron', () => ({ app: electronApp, session: { fromPartition } }))
vi.mock('../../window/app-window-registry', () => ({ mainWindow: () => null }))
vi.mock('../../startup/diagnostics/startup-diagnostics', () => ({ logStartupMilestone: vi.fn() }))
vi.mock('../../orca-profiles/cloud-auth/active-team-capabilities', () => ({}))
vi.mock('../../orca-profiles/profile-storage-paths', () => ({}))
vi.mock('../updater-service-slot', () => ({ loadUpdaterService }))
vi.mock('../releases/updater-emergency-policy', () => ({
  getEmergencyUpdateFloor: () => null,
  watchEmergencyUpdateFloor: () => () => {}
}))
vi.mock('../releases/updater-release-policy', () => ({ applyEmergencyUpdateFloor: () => null }))

describe('scheduleMainWindowAutoUpdaterSetup', () => {
  beforeEach(() => {
    vi.resetModules()
    vi.useFakeTimers()
    loadUpdaterService.mockReset()
    electronApp.removeAllListeners()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  async function scheduleForShownWindow(): Promise<EventEmitter> {
    const { scheduleMainWindowAutoUpdaterSetup } = await import('./main-window-updater')
    const window = Object.assign(new EventEmitter(), { isDestroyed: () => false })
    scheduleMainWindowAutoUpdaterSetup(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: scheduling reads only once() and isDestroyed()
      window as unknown as BrowserWindow,
      createDetachedNativeSettingsProjection(tmpdir())
    )
    window.emit('ready-to-show')
    return window
  }

  it('keeps the updater partition idle through setup, proxy edits and unrelated login events', async () => {
    loadUpdaterService.mockResolvedValue({ setupAutoUpdater: () => {} })
    const { ensureAutoUpdaterConfigured } = await import('./main-window-updater')
    await expect(ensureAutoUpdaterConfigured()).rejects.toThrow()
    await scheduleForShownWindow()
    await ensureAutoUpdaterConfigured()
    await ensureAutoUpdaterConfigured()

    const { applyProxyToElectronUpdaterSession, handleElectronUpdaterProxyLogin } =
      await import('./electron-updater-proxy-session')
    await applyProxyToElectronUpdaterSession({ httpProxyUrl: 'http://proxy.test:8080' })
    handleElectronUpdaterProxyLogin(
      { isProxy: true, host: 'proxy.test', port: 8080, scheme: 'basic', realm: '' },
      () => {
        throw new Error('Unexpected credentials')
      }
    )
    expect(fromPartition).not.toHaveBeenCalled()
  })

  it('starts updater setup a few seconds after first paint, not on the paint tick', async () => {
    await scheduleForShownWindow()

    await vi.advanceTimersByTimeAsync(2_999)
    expect(loadUpdaterService).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(loadUpdaterService).toHaveBeenCalledTimes(1)
  })

  it('still sets up after a quit another handler canceled', async () => {
    await scheduleForShownWindow()
    // A canceled quit emits before-quit but never will-quit.
    electronApp.emit('before-quit', { defaultPrevented: true })

    await vi.advanceTimersByTimeAsync(3_000)
    expect(loadUpdaterService).toHaveBeenCalledTimes(1)
  })

  it('never sets up once the quit is final', async () => {
    await scheduleForShownWindow()
    electronApp.emit('before-quit', { defaultPrevented: false })
    electronApp.emit('will-quit', { defaultPrevented: false })

    await vi.advanceTimersByTimeAsync(20_000)
    expect(loadUpdaterService).not.toHaveBeenCalled()
  })

  it('reruns setup before a menu check when the first service load failed', async () => {
    const calls: string[] = []
    const updaterService = { setupAutoUpdater: () => calls.push('setup') }
    loadUpdaterService
      .mockRejectedValueOnce(new Error('simulated chunk load failure'))
      .mockResolvedValue(updaterService)
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    await scheduleForShownWindow()
    await vi.advanceTimersByTimeAsync(3_000)
    expect(warn).toHaveBeenCalledWith('[updater] deferred setup failed:', expect.any(Error))
    expect(calls).toEqual([])

    const { ensureAutoUpdaterConfigured } = await import('./main-window-updater')
    await ensureAutoUpdaterConfigured()
    expect(calls).toEqual(['setup'])
    warn.mockRestore()
  })
})
