import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BrowserWindow } from 'electron'
import type { NativeSettingsProjection } from '../../core-desktop/native-settings-projection'

const loadUpdaterService = vi.fn(() => new Promise<never>(() => {}))
const electronApp = Object.assign(new EventEmitter(), { getVersion: () => '1.0.0' })

vi.mock('electron', () => ({ app: electronApp }))
vi.mock('../../window/app-window-registry', () => ({ mainWindow: () => null }))
vi.mock('../../startup/diagnostics/startup-diagnostics', () => ({ logStartupMilestone: vi.fn() }))
vi.mock('../../orca-profiles/cloud-auth/active-team-capabilities', () => ({}))
vi.mock('../../orca-profiles/profile-storage-paths', () => ({}))
vi.mock('../updater-service-slot', () => ({ loadUpdaterService }))

describe('scheduleMainWindowAutoUpdaterSetup', () => {
  beforeEach(() => {
    vi.resetModules()
    vi.useFakeTimers()
    loadUpdaterService.mockClear()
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
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: setup stops at the pending service load, before settings are read
      {} as NativeSettingsProjection
    )
    window.emit('ready-to-show')
    return window
  }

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
})
