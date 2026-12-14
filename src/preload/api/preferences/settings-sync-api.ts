import type {
  SettingsSyncActionResult,
  SettingsSyncBackupSummary,
  SettingsSyncCategories,
  SettingsSyncConflictChoice,
  SettingsSyncHistoryEntry,
  SettingsSyncStatus,
  SettingsSyncStrategy
} from '../../../shared/settings-sync/settings-sync-types'

export type SettingsSyncApi = {
  getStatus: () => Promise<SettingsSyncStatus>
  enable: (args?: {
    strategy?: SettingsSyncStrategy
    resolutions?: Record<string, SettingsSyncConflictChoice>
    reviewed?: {
      remoteSyncGeneration: number
      remoteRevision: number
      localFingerprint: string
    }
  }) => Promise<SettingsSyncActionResult>
  cancelFirstSync: () => Promise<SettingsSyncActionResult>
  disable: () => Promise<SettingsSyncActionResult>
  syncNow: () => Promise<SettingsSyncActionResult>
  setCategories: (categories: Partial<SettingsSyncCategories>) => Promise<SettingsSyncActionResult>
  resolveConflicts: (
    resolutions: Record<string, SettingsSyncConflictChoice>
  ) => Promise<SettingsSyncActionResult>
  setIgnoredKeys: (keys: string[]) => Promise<SettingsSyncActionResult>
  setDeviceLabel: (label: string | null) => Promise<SettingsSyncActionResult>
  undoLastSync: () => Promise<SettingsSyncActionResult>
  listBackups: () => Promise<SettingsSyncBackupSummary[]>
  restoreBackup: (args: {
    backupId: string
    mode: 'pause' | 'push'
  }) => Promise<SettingsSyncActionResult>
  listCloudHistory: () => Promise<SettingsSyncHistoryEntry[]>
  restoreCloudRevision: (args: {
    revision: number
    mode: 'pause' | 'push'
  }) => Promise<SettingsSyncActionResult>
  clearCloud: () => Promise<SettingsSyncActionResult>
  onStatusChanged: (callback: (status: SettingsSyncStatus) => void) => () => void
}
