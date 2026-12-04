import type { SettingsSearchEntry } from '../search/settings-search'
import { translate } from '@/i18n/i18n'
import { translateSearchKeyword } from '../search/settings-search-keywords'
import { createLocalizedCatalog } from '@/i18n/localized-catalog'

export const getDocPreviewTrustedFoldersSearchEntry = createLocalizedCatalog(
  (): SettingsSearchEntry => ({
    title: translate('settings.browser.previewFolders.title', 'Trusted preview folders'),
    description: translate(
      'settings.browser.previewFolders.description',
      'HTML previews can always read files in these folders. Choose "Always allow" on a preview to add one.'
    ),
    keywords: [
      ...translateSearchKeyword('settings.browser.previewFolders.search.preview', 'preview'),
      ...translateSearchKeyword('settings.browser.previewFolders.search.html', 'html'),
      ...translateSearchKeyword('settings.browser.previewFolders.search.folders', 'folders'),
      ...translateSearchKeyword('settings.browser.previewFolders.search.trusted', 'trusted'),
      ...translateSearchKeyword('settings.browser.previewFolders.search.allow', 'allow')
    ]
  })
)
