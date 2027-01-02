import { app, ipcMain } from 'electron'
import type { IpcMainInvokeEvent } from 'electron'
import type {
  ReleaseBuildListResult,
  UpdateCheckOptions
} from '../../../shared/updater/update-status-types'
import { RELEASE_CHANNELS, type ReleaseChannel } from '../../../shared/updater/release-channel'
import { isFullTrustUIRendererMainFrame } from '../../ipc/ui'
import { updaterErrorMessage } from './updater-coded-error'
import { updaterCodedMessage } from '../../../shared/updater/updater-failure-copy'
import { getLoadedUpdateStatus, loadUpdaterService } from '../updater-service-slot'
import { resolveAutoRestartAfterUpdateAvailability } from '../install/auto-restart-availability'
import { readLinuxPackageType } from '../linux-package/linux-update-package-type'
import { ensureAutoUpdaterConfigured } from './main-window-updater'

export const UPDATER_IPC_CHANNELS = [
  'updater:getStatus',
  'updater:getVersion',
  'updater:getAutoRestartAvailability',
  'updater:check',
  'updater:download',
  'updater:quitAndInstall',
  'updater:getInstallReadiness',
  'updater:dismissNudge',
  'updater:dismissAvailableUpdate',
  'updater:snoozeRequiredUpdate',
  'updater:getLinuxPackageInstallInstructions',
  'updater:showLinuxPackage',
  'updater:listBuilds'
] as const

export function registerUpdaterHandlers(): void {
  for (const channel of UPDATER_IPC_CHANNELS) {
    ipcMain.removeHandler(channel)
  }

  ipcMain.handle('updater:getStatus', () => getLoadedUpdateStatus())
  ipcMain.handle('updater:getVersion', () => app.getVersion())
  ipcMain.handle('updater:getAutoRestartAvailability', async () =>
    resolveAutoRestartAfterUpdateAvailability({
      platform: process.platform,
      execPath: process.execPath,
      env: process.env,
      linuxPackageType: await readLinuxPackageType()
    })
  )
  ipcMain.handle('updater:check', async (event, options?: UpdateCheckOptions) => {
    assertTrustedUpdaterSender(event)
    await ensureAutoUpdaterConfigured()
    return (await loadUpdaterService()).checkForUpdatesFromMenu(options)
  })
  ipcMain.handle('updater:download', async (event) => {
    assertTrustedUpdaterSender(event)
    return (await loadUpdaterService()).downloadUpdate()
  })
  ipcMain.handle(
    'updater:quitAndInstall',
    async (event, options?: { afterDownload?: unknown } | null) => {
      assertTrustedUpdaterSender(event)
      return (await loadUpdaterService()).quitAndInstall({
        afterDownload: options?.afterDownload === true
      })
    }
  )
  ipcMain.handle('updater:getInstallReadiness', async (_event, expectedVersion?: unknown) =>
    (await loadUpdaterService()).getInstallReadiness(
      typeof expectedVersion === 'string' ? expectedVersion : undefined
    )
  )
  ipcMain.handle('updater:dismissNudge', async (event) => {
    assertTrustedUpdaterSender(event)
    return (await loadUpdaterService()).dismissNudge()
  })
  ipcMain.handle('updater:dismissAvailableUpdate', async (event) => {
    assertTrustedUpdaterSender(event)
    return (await loadUpdaterService()).dismissAvailableUpdate()
  })
  ipcMain.handle('updater:snoozeRequiredUpdate', async (event) => {
    assertTrustedUpdaterSender(event)
    return (await loadUpdaterService()).snoozeRequiredUpdate()
  })
  // Package paths/native reveal belong only to the current trusted main renderer; refuse guests, popouts and stale/utility windows.
  ipcMain.handle('updater:getLinuxPackageInstallInstructions', async (event) => {
    assertTrustedUpdaterSender(event)
    return (await loadUpdaterService()).getLinuxPackageInstallInstructions()
  })
  ipcMain.handle('updater:showLinuxPackage', async (event) => {
    assertTrustedUpdaterSender(event)
    return (await loadUpdaterService()).showLinuxPackage()
  })
  ipcMain.handle(
    'updater:listBuilds',
    async (
      _event,
      channel: ReleaseChannel,
      options?: { force?: boolean }
    ): Promise<ReleaseBuildListResult> => {
      if (!RELEASE_CHANNELS.includes(channel)) {
        return { ok: false, channel, ...updaterCodedMessage('unknownReleaseChannel', { channel }) }
      }
      try {
        return {
          ok: true,
          channel,
          builds: await (
            await loadUpdaterService()
          ).listAvailableReleaseBuilds(channel, { force: options?.force === true })
        }
      } catch (error) {
        // Return expected network/rate-limit failures as data for the build picker.
        return { ok: false, channel, ...updaterErrorMessage(error) }
      }
    }
  )
}

function assertTrustedUpdaterSender(event: IpcMainInvokeEvent): void {
  if (!isFullTrustUIRendererMainFrame(event)) {
    throw new Error('Unauthorized updater sender')
  }
}
