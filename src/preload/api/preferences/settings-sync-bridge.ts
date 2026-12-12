import { ipcRenderer } from 'electron'
import {
  SETTINGS_SYNC_STATUS_CHANGED_CHANNEL,
  type SettingsSyncActionResult,
  type SettingsSyncCategories,
  type SettingsSyncStatus,
  type SettingsSyncStrategy
} from '../../../shared/settings-sync/settings-sync-types'
import type { SettingsSyncApi } from './settings-sync-api'

export const settingsSyncApi = {
  getStatus: (): Promise<SettingsSyncStatus> => ipcRenderer.invoke('settingsSync:getStatus'),

  enable: (args?: { strategy?: SettingsSyncStrategy }): Promise<SettingsSyncActionResult> =>
    ipcRenderer.invoke('settingsSync:enable', args),

  cancelFirstSync: (): Promise<SettingsSyncActionResult> =>
    ipcRenderer.invoke('settingsSync:cancelFirstSync'),

  disable: (): Promise<SettingsSyncActionResult> => ipcRenderer.invoke('settingsSync:disable'),

  syncNow: (): Promise<SettingsSyncActionResult> => ipcRenderer.invoke('settingsSync:syncNow'),

  setCategories: (categories: Partial<SettingsSyncCategories>): Promise<SettingsSyncActionResult> =>
    ipcRenderer.invoke('settingsSync:setCategories', categories),

  undoLastSync: (): Promise<SettingsSyncActionResult> =>
    ipcRenderer.invoke('settingsSync:undoLastSync'),

  clearCloud: (): Promise<SettingsSyncActionResult> =>
    ipcRenderer.invoke('settingsSync:clearCloud'),

  onStatusChanged: (callback: (status: SettingsSyncStatus) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, status: SettingsSyncStatus): void =>
      callback(status)
    ipcRenderer.on(SETTINGS_SYNC_STATUS_CHANGED_CHANNEL, listener)
    return () => ipcRenderer.removeListener(SETTINGS_SYNC_STATUS_CHANGED_CHANNEL, listener)
  }
} satisfies SettingsSyncApi
