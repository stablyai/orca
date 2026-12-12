import { createLocalizedCatalog } from '@/i18n/localized-catalog'
import { translate } from '@/i18n/i18n'
import type { SettingsSearchEntry } from '../search/settings-search'
import { translateSearchKeyword } from '../search/settings-search-keywords'

export type SettingsSyncSearchParts = {
  overview: SettingsSearchEntry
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
      ...translateSearchKeyword('settings.settingsSync.keyword.conflicts', 'conflicts'),
      ...translateSearchKeyword('settings.settingsSync.keyword.inspect', 'inspect synced data')
    ]
  },
  categories: {
    title: translate('settings.settingsSync.categoriesHeading', 'What to sync'),
    description: translate(
      'settings.settingsSync.categoriesDescription',
      'Choose which portable categories sync on this computer. Turning one off keeps your cloud copy intact.'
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
      'Excluded settings stay untouched by cloud pulls and are never pushed from this computer.'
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
      'Paths, secrets, accounts, permissions, and hardware settings never sync'
    ),
    keywords: [
      ...translateSearchKeyword('settings.settingsSync.keyword.privacy', 'privacy'),
      ...translateSearchKeyword('settings.settingsSync.keyword.secrets', 'secrets')
    ]
  },
  history: {
    title: translate('settings.settingsSync.historyLabel', 'Backups & cloud history'),
    description: translate(
      'settings.settingsSync.historyDescription',
      'Browse automatic local snapshots and recent cloud versions to restore earlier settings.'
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
      'Restore settings saved before the last cloud pull and pause sync here.'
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
      'Remove your synced snapshot and cloud history from Orca Cloud and turn off sync across your computers. Local settings stay intact.'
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
    parts.categories,
    parts.ignoredKeys,
    parts.localOnly,
    parts.history,
    parts.undo,
    parts.clearCloud
  ]
})
