import type {
  SettingsSyncActionResult,
  SettingsSyncCategories,
  SettingsSyncStatus,
  SettingsSyncStrategy
} from '../../../shared/settings-sync/settings-sync-types'

export type SettingsSyncApi = {
  getStatus: () => Promise<SettingsSyncStatus>
  enable: (args?: { strategy?: SettingsSyncStrategy }) => Promise<SettingsSyncActionResult>
  cancelFirstSync: () => Promise<SettingsSyncActionResult>
  disable: () => Promise<SettingsSyncActionResult>
  syncNow: () => Promise<SettingsSyncActionResult>
  setCategories: (categories: Partial<SettingsSyncCategories>) => Promise<SettingsSyncActionResult>
  undoLastSync: () => Promise<SettingsSyncActionResult>
  clearCloud: () => Promise<SettingsSyncActionResult>
  onStatusChanged: (callback: (status: SettingsSyncStatus) => void) => () => void
}
