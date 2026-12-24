import { translate } from '@/i18n/i18n'
import { createLocalizedCatalog } from '@/i18n/localized-catalog'
import { translateSearchKeyword } from '../search/settings-search-keywords'
import type { SettingsSearchEntry } from '../search/settings-search'
import { SETTINGS_FILE_NAME } from '../../../../../shared/settings/settings-file/settings-file-types'
import { GENERAL_SETTING_ANCHORS } from './general-setting-anchors'

export const getSettingsFileSearchEntry = createLocalizedCatalog((): SettingsSearchEntry => ({
  targetSectionId: GENERAL_SETTING_ANCHORS.settingsFile,
  title: translate('settings.general.settingsFile.title', 'Settings file'),
  description: translate(
    'settings.general.settingsFile.description',
    'Your preferences, in a file you can sync or keep with your dotfiles. Accounts, folders and commands aren’t in it.'
  ),
  keywords: [
    SETTINGS_FILE_NAME,
    ...translateSearchKeyword('settings.general.search.keywords.dotfiles', 'dotfiles'),
    ...translateSearchKeyword('settings.general.search.keywords.sync', 'sync'),
    ...translateSearchKeyword('settings.general.search.keywords.backup', 'backup')
  ]
}))
