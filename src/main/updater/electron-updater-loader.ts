import { session } from 'electron'
import { enableResume } from './resumable-update'
import type { autoUpdater as electronUpdaterAutoUpdater } from 'electron-updater'

export type ElectronAutoUpdater = typeof electronUpdaterAutoUpdater

export function loadElectronAutoUpdater(): ElectronAutoUpdater {
  // Loading validates app.getVersion(); defer until packaged-update guards pass.
  const updater = (require('electron-updater') as { autoUpdater: ElectronAutoUpdater }).autoUpdater
  enableResume(updater, (url, init) =>
    session.fromPartition('electron-updater', { cache: false }).fetch(url, init)
  )
  return updater
}
