import { createLocalizedCatalog } from '@/i18n/localized-catalog'
import { translate } from '@/i18n/i18n'
import type { SettingsSearchEntry } from '../search/settings-search'
import { translateSearchKeyword } from '../search/settings-search-keywords'

export type SettingsSyncSearchParts = {
  overview: SettingsSearchEntry
  turnOff: SettingsSearchEntry
  categories: SettingsSearchEntry
  ignoredKeys: SettingsSearchEntry
  localOnly: SettingsSearchEntry
  history: SettingsSearchEntry
  undo: SettingsSearchEntry
  clearCloud: SettingsSearchEntry
}

export const getSettingsSyncSearchParts = createLocalizedCatalog<SettingsSyncSearchParts>(() => ({
  overview: {
    title: translate('settings.settingsSync.title', 'Settings Sync'),
    description: translate(
      'settings.settingsSync.description',
      'Keep portable Orca preferences and shortcuts aligned across computers using your Orca account.'
    ),
    keywords: [
      ...translateSearchKeyword('settings.settingsSync.keyword.sync', 'sync'),
      ...translateSearchKeyword('settings.settingsSync.keyword.settingsSync', 'settings sync'),
      ...translateSearchKeyword('settings.settingsSync.keyword.cloud', 'cloud'),
      ...translateSearchKeyword('settings.settingsSync.keyword.backup', 'backup'),
      ...translateSearchKeyword('settings.settingsSync.keyword.devices', 'devices'),
      ...translateSearchKeyword('settings.settingsSync.keyword.conflicts', 'conflicts')
    ]
  },
  turnOff: {
    title: translate('settings.settingsSync.turnOffRowLabel', 'Sync on this computer'),
    description: translate(
      'settings.settingsSync.turnOffRowDescription',
      'Your cloud settings are preserved.'
    ),
    keywords: [
      ...translateSearchKeyword('settings.settingsSync.keyword.turnOff', 'turn off'),
      ...translateSearchKeyword('settings.settingsSync.keyword.disable', 'disable sync'),
      ...translateSearchKeyword('settings.settingsSync.keyword.pause', 'pause sync')
    ]
  },
  categories: {
    title: translate('settings.settingsSync.categoriesHeading', 'What to sync'),
    description: translate(
      'settings.settingsSync.categoriesDescription',
      'Choose which portable categories sync on this computer.'
    ),
    keywords: [
      ...translateSearchKeyword('settings.settingsSync.keyword.keybindings', 'keybindings'),
      ...translateSearchKeyword('settings.settingsSync.keyword.shortcuts', 'shortcuts'),
      ...translateSearchKeyword('settings.settingsSync.keyword.themes', 'themes')
    ]
  },
  ignoredKeys: {
    title: translate('settings.settingsSync.deviceLabelTitle', 'Device label'),
    description: translate(
      'settings.settingsSync.ignoredKeysDesc',
      'Excluded from sync on this computer.'
    ),
    keywords: [
      ...translateSearchKeyword('settings.settingsSync.keyword.keepLocal', 'keep local'),
      ...translateSearchKeyword('settings.settingsSync.keyword.ignored', 'ignored settings'),
      ...translateSearchKeyword('settings.settingsSync.keyword.deviceLabel', 'device label')
    ]
  },
  localOnly: {
    title: translate('settings.settingsSync.localOnlyHeading', 'Privacy & what stays local'),
    description: translate(
      'settings.settingsSync.localOnlyToggle',
      'Sensitive settings stay local.'
    ),
    keywords: [
      ...translateSearchKeyword('settings.settingsSync.keyword.privacy', 'privacy'),
      ...translateSearchKeyword('settings.settingsSync.keyword.secrets', 'secrets')
    ]
  },
  history: {
    title: translate('settings.settingsSync.historyLabel', 'History'),
    description: translate(
      'settings.settingsSync.historyDescription',
      'Local snapshots and recent cloud versions.'
    ),
    keywords: [
      ...translateSearchKeyword('settings.settingsSync.keyword.history', 'history'),
      ...translateSearchKeyword('settings.settingsSync.keyword.backups', 'backups'),
      ...translateSearchKeyword('settings.settingsSync.keyword.snapshots', 'snapshots')
    ]
  },
  undo: {
    title: translate('settings.settingsSync.undoLabel', 'Undo last sync'),
    description: translate(
      'settings.settingsSync.undoDescription',
      'Restore settings before the last pull and pause sync.'
    ),
    keywords: [
      ...translateSearchKeyword('settings.settingsSync.keyword.undo', 'undo'),
      ...translateSearchKeyword('settings.settingsSync.keyword.restore', 'restore')
    ]
  },
  clearCloud: {
    title: translate('settings.settingsSync.clearCloudLabel', 'Delete cloud copy'),
    description: translate(
      'settings.settingsSync.clearCloudDescription',
      'Remove cloud snapshot and history. Local settings stay intact.'
    ),
    keywords: [
      ...translateSearchKeyword('settings.settingsSync.keyword.deleteCloud', 'delete cloud copy'),
      ...translateSearchKeyword('settings.settingsSync.keyword.clearCloud', 'clear cloud')
    ]
  }
}))

export const getSettingsSyncSearchEntries = createLocalizedCatalog(() => {
  const parts = getSettingsSyncSearchParts()
  return [
    parts.overview,
    parts.turnOff,
    parts.categories,
    parts.ignoredKeys,
    parts.localOnly,
    parts.history,
    parts.undo,
    parts.clearCloud
  ]
})
