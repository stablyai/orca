import type {
  autoUpdater as electronUpdaterAutoUpdater,
  CancellationToken as ElectronUpdaterCancellationToken
} from 'electron-updater'

export type ElectronAutoUpdater = typeof electronUpdaterAutoUpdater
export type DownloadCancellationToken = ElectronUpdaterCancellationToken

type ElectronUpdaterModule = {
  autoUpdater: ElectronAutoUpdater
  CancellationToken: new () => DownloadCancellationToken
}

function loadElectronUpdaterModule(): ElectronUpdaterModule {
  // Loading validates app.getVersion(); defer until packaged-update guards pass.
  return require('electron-updater')
}

export function loadElectronAutoUpdater(): ElectronAutoUpdater {
  return loadElectronUpdaterModule().autoUpdater
}

export function createDownloadCancellationToken(): DownloadCancellationToken {
  return new (loadElectronUpdaterModule().CancellationToken)()
}
