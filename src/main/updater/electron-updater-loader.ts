import type { autoUpdater as electronUpdaterAutoUpdater, CancellationToken } from 'electron-updater'

export type ElectronAutoUpdater = typeof electronUpdaterAutoUpdater

export function createDownloadToken(): CancellationToken {
  const updater: { CancellationToken: typeof CancellationToken } = require('electron-updater')
  return new updater.CancellationToken()
}

export function loadElectronAutoUpdater(): ElectronAutoUpdater {
  // Loading validates app.getVersion(); defer until packaged-update guards pass.
  return (require('electron-updater') as { autoUpdater: ElectronAutoUpdater }).autoUpdater
}
