import type { SettingsSearchEntry } from '../search/settings-search'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import { searchKeywords } from '../search/settings-search-keywords'

export const getFileExplorerSortModeEntry = (t: Translate = translate): SettingsSearchEntry => ({
  title: t('settings.fileExplorerSortMode.title', 'Sort order'),
  description: t(
    'settings.fileExplorerSortMode.description',
    'Show folders before files, after files, or mixed in by name.'
  ),
  keywords: searchKeywords(
    [
      ['settings.fileExplorerSortMode.keywords.sort', 'sort'],
      ['settings.fileExplorerSortMode.keywords.foldersFirst', 'folders first'],
      ['settings.fileExplorerSortMode.keywords.filesFirst', 'files first'],
      ['settings.fileExplorerSortMode.keywords.fileExplorer', 'file explorer']
    ],
    t
  )
})
