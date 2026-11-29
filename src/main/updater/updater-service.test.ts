import { afterEach, describe, expect, it, vi } from 'vitest'

const loadElectronAutoUpdater = vi.hoisted(() =>
  vi.fn(() => {
    throw new Error('electron-updater must not load while updates are unconfigured')
  })
)
const netFetch = vi.hoisted(() =>
  vi.fn(async () => {
    throw new Error('update network calls must not run while updates are unconfigured')
  })
)

vi.mock('electron', async () => {
  const { EventEmitter } = await import('node:events')
  return {
    app: Object.assign(new EventEmitter(), { isPackaged: true, getVersion: () => '1.4.214' }),
    autoUpdater: new EventEmitter(),
    powerMonitor: new EventEmitter(),
    net: { fetch: netFetch }
  }
})
vi.mock('./electron-updater-loader', () => ({ loadElectronAutoUpdater }))
vi.mock('../orca-profiles/cloud-auth/desktop-client-report', () => ({
  setDesktopReportUpdateStatus: vi.fn()
}))

import * as updaterService from './updater-service'
import { applyAutomaticUpdatesSetting as applySettingsAutomaticUpdates } from './updater-service-slot'
import { UpdaterSetup } from './lifecycle/updater-setup'

describe('application updates', () => {
  afterEach(() => {
    vi.clearAllMocks()
    vi.restoreAllMocks()
  })

  it('fails closed for packaged automatic, manual, download, install, and release-list paths', async () => {
    const applyAutomaticUpdates = vi.spyOn(UpdaterSetup.prototype, 'applyAutomaticUpdatesSetting')
    updaterService.setupAutoUpdater(null)
    updaterService.checkForUpdates()
    updaterService.downloadUpdate()
    updaterService.quitAndInstall()
    updaterService.applyAutomaticUpdatesSetting(true)
    applySettingsAutomaticUpdates(true)
    updaterService.applyTeamPolicyBeforeQuit()
    updaterService.checkForUpdatesFromMenu()

    expect(applyAutomaticUpdates).not.toHaveBeenCalled()
    expect(loadElectronAutoUpdater).not.toHaveBeenCalled()
    expect(netFetch).not.toHaveBeenCalled()
    expect(updaterService.getUpdateStatus()).toMatchObject({
      state: 'error',
      messageCode: 'applicationUpdatesDisabled',
      userInitiated: true,
      retryable: false
    })
    expect(updaterService.isQuittingForUpdate()).toBe(false)
    expect(updaterService.isNativeUpdateInstallUnderWay()).toBe(false)

    expect(updaterService.getRemoteServerUpdateSupport()).toMatchObject({
      automatic: false,
      reason: 'updater-unavailable'
    })
    expect(() => updaterService.checkForRemoteServerUpdate('runtime')).toThrow(
      'remote_update_manual_required'
    )
    expect(() => updaterService.downloadRemoteServerUpdate('runtime')).toThrow(
      'remote_update_manual_required'
    )
    expect(() => updaterService.installRemoteServerUpdate('runtime')).toThrow(
      'remote_update_manual_required'
    )
    await expect(updaterService.listAvailableReleaseBuilds('stable')).rejects.toMatchObject({
      coded: { messageCode: 'applicationUpdatesDisabled' }
    })
    await expect(updaterService.getLinuxPackageInstallInstructions()).rejects.toMatchObject({
      coded: { messageCode: 'applicationUpdatesDisabled' }
    })
    await expect(updaterService.showLinuxPackage()).rejects.toMatchObject({
      coded: { messageCode: 'applicationUpdatesDisabled' }
    })
  })
})
