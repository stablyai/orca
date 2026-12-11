import { app, ipcMain } from 'electron'
import type { IpcMainInvokeEvent } from 'electron'
import type { IpcHandleRegistrar } from '../../ipc/lazy-ipc-handle-group'
import type {
  ReleaseBuildListResult,
  UpdateCheckOptions
} from '../../../shared/updater/update-status-types'
import { RELEASE_CHANNELS, type ReleaseChannel } from '../../../shared/updater/release-channel'
import { isTrustedUIRenderer } from '../../ipc/ui'
import { updaterErrorMessage } from './updater-coded-error'
import { updaterCodedMessage } from '../../../shared/updater/updater-failure-copy'
import { getLoadedUpdateStatus, loadUpdaterService } from '../updater-service-slot'
import { ensureAutoUpdaterConfigured } from './main-window-updater'

const UPDATER_IPC_CHANNELS = [
  'updater:getStatus',
  'updater:getVersion',
  'updater:check',
  'updater:download',
  'updater:quitAndInstall',
  'updater:dismissNudge',
  'updater:dismissAvailableUpdate',
  'updater:snoozeRequiredUpdate',
  'updater:getLinuxPackageInstallInstructions',
  'updater:showLinuxPackage',
  'updater:listBuilds'
] as const

export function registerUpdaterHandlers(ipc: IpcHandleRegistrar = ipcMain): void {
  if (ipc === ipcMain) {
    for (const channel of UPDATER_IPC_CHANNELS) {
      ipcMain.removeHandler(channel)
    }
  }

  ipc.handle('updater:getStatus', () => getLoadedUpdateStatus())
  ipc.handle('updater:getVersion', () => app.getVersion())
  ipc.handle('updater:check', async (_event, options?: UpdateCheckOptions) => {
    await ensureAutoUpdaterConfigured()
    return (await loadUpdaterService()).checkForUpdatesFromMenu(options)
  })
  ipc.handle('updater:download', async () => (await loadUpdaterService()).downloadUpdate())
  ipc.handle('updater:quitAndInstall', async () => (await loadUpdaterService()).quitAndInstall())
  ipc.handle('updater:dismissNudge', async () => (await loadUpdaterService()).dismissNudge())
  ipc.handle('updater:dismissAvailableUpdate', async () =>
    (await loadUpdaterService()).dismissAvailableUpdate()
  )
  ipc.handle('updater:snoozeRequiredUpdate', async (event) => {
    assertTrustedUpdaterRecoverySender(event)
    return (await loadUpdaterService()).snoozeRequiredUpdate()
  })
  // Package paths/native reveal belong only to the current trusted main renderer; refuse guests, popouts and stale/utility windows.
  ipc.handle('updater:getLinuxPackageInstallInstructions', async (event) => {
    assertTrustedUpdaterRecoverySender(event)
    return (await loadUpdaterService()).getLinuxPackageInstallInstructions()
  })
  ipc.handle('updater:showLinuxPackage', async (event) => {
    assertTrustedUpdaterRecoverySender(event)
    return (await loadUpdaterService()).showLinuxPackage()
  })
  ipc.handle(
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

function assertTrustedUpdaterRecoverySender(event: IpcMainInvokeEvent): void {
  if (!isTrustedUIRenderer(event.sender)) {
    throw new Error('Unauthorized updater package recovery sender')
  }
}
