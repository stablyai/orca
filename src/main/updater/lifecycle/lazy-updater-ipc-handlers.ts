import { registerLazyIpcHandleGroup } from '../../ipc/lazy-ipc-handle-group'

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

export function registerLazyUpdaterHandlers(): void {
  registerLazyIpcHandleGroup(UPDATER_IPC_CHANNELS, async (ipc) => {
    const { registerUpdaterHandlers } = await import('./updater-ipc-handlers')
    registerUpdaterHandlers(ipc)
  })
}
