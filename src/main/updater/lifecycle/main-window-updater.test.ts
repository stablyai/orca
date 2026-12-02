import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BrowserWindow } from 'electron'
import type { NativeSettingsProjection } from '../../core-desktop/native-settings-projection'

const loadUpdaterService = vi.fn(() => new Promise<never>(() => {}))

vi.mock('electron', () => ({
  app: { getVersion: () => '1.0.0', once: vi.fn(), removeListener: vi.fn() }
}))
vi.mock('../../ipc/ui', () => ({ getTrustedUIRendererWindow: () => null }))
vi.mock('../../startup/diagnostics/startup-diagnostics', () => ({ logStartupMilestone: vi.fn() }))
vi.mock('../../orca-profiles/cloud-auth/active-team-capabilities', () => ({}))
vi.mock('../../orca-profiles/profile-storage-paths', () => ({}))
vi.mock('../updater-service-slot', () => ({ loadUpdaterService }))

describe('scheduleMainWindowAutoUpdaterSetup', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    loadUpdaterService.mockClear()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('starts updater setup a few seconds after first paint, not on the paint tick', async () => {
    const { scheduleMainWindowAutoUpdaterSetup } = await import('./main-window-updater')
    const window = Object.assign(new EventEmitter(), { isDestroyed: () => false })
    scheduleMainWindowAutoUpdaterSetup(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: scheduling reads only once() and isDestroyed()
      window as unknown as BrowserWindow,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: setup stops at the pending service load, before settings are read
      {} as NativeSettingsProjection
    )
    window.emit('ready-to-show')

    await vi.advanceTimersByTimeAsync(2_999)
    expect(loadUpdaterService).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(loadUpdaterService).toHaveBeenCalledTimes(1)
  })
})
