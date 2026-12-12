import { ipcRenderer } from 'electron'
import {
  SETTINGS_SYNC_STATUS_CHANGED_CHANNEL,
  type SettingsSyncActionResult,
  type SettingsSyncBackupSummary,
  type SettingsSyncCategories,
  type SettingsSyncConflictChoice,
  type SettingsSyncHistoryEntry,
  type SettingsSyncInspectResult,
  type SettingsSyncStatus,
  type SettingsSyncStrategy
} from '../../../shared/settings-sync/settings-sync-types'
import type { SettingsSyncApi } from './settings-sync-api'

export const settingsSyncApi = {
  getStatus: (): Promise<SettingsSyncStatus> => ipcRenderer.invoke('settingsSync:getStatus'),

  enable: (args?: {
    strategy?: SettingsSyncStrategy
    resolutions?: Record<string, SettingsSyncConflictChoice>
  }): Promise<SettingsSyncActionResult> => ipcRenderer.invoke('settingsSync:enable', args),

  cancelFirstSync: (): Promise<SettingsSyncActionResult> =>
    ipcRenderer.invoke('settingsSync:cancelFirstSync'),

  disable: (): Promise<SettingsSyncActionResult> => ipcRenderer.invoke('settingsSync:disable'),

  syncNow: (): Promise<SettingsSyncActionResult> => ipcRenderer.invoke('settingsSync:syncNow'),

  setCategories: (categories: Partial<SettingsSyncCategories>): Promise<SettingsSyncActionResult> =>
    ipcRenderer.invoke('settingsSync:setCategories', categories),

  resolveConflicts: (
    resolutions: Record<string, SettingsSyncConflictChoice>
  ): Promise<SettingsSyncActionResult> =>
    ipcRenderer.invoke('settingsSync:resolveConflicts', resolutions),

  setIgnoredKeys: (keys: string[]): Promise<SettingsSyncActionResult> =>
    ipcRenderer.invoke('settingsSync:setIgnoredKeys', keys),

  setDeviceLabel: (label: string | null): Promise<SettingsSyncActionResult> =>
    ipcRenderer.invoke('settingsSync:setDeviceLabel', label),

  undoLastSync: (): Promise<SettingsSyncActionResult> =>
    ipcRenderer.invoke('settingsSync:undoLastSync'),

  listBackups: (): Promise<SettingsSyncBackupSummary[]> =>
    ipcRenderer.invoke('settingsSync:listBackups'),

  restoreBackup: (args: {
    backupId: string
    mode: 'pause' | 'push'
  }): Promise<SettingsSyncActionResult> => ipcRenderer.invoke('settingsSync:restoreBackup', args),

  listCloudHistory: (): Promise<SettingsSyncHistoryEntry[]> =>
    ipcRenderer.invoke('settingsSync:listCloudHistory'),

  restoreCloudRevision: (args: {
    revision: number
    mode: 'pause' | 'push'
  }): Promise<SettingsSyncActionResult> =>
    ipcRenderer.invoke('settingsSync:restoreCloudRevision', args),

  inspectPayload: (): Promise<SettingsSyncInspectResult> =>
    ipcRenderer.invoke('settingsSync:inspectPayload'),

  clearCloud: (): Promise<SettingsSyncActionResult> =>
    ipcRenderer.invoke('settingsSync:clearCloud'),

  onStatusChanged: (callback: (status: SettingsSyncStatus) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, status: SettingsSyncStatus): void =>
      callback(status)
    ipcRenderer.on(SETTINGS_SYNC_STATUS_CHANGED_CHANNEL, listener)
    return () => ipcRenderer.removeListener(SETTINGS_SYNC_STATUS_CHANGED_CHANNEL, listener)
  }
} satisfies SettingsSyncApi
