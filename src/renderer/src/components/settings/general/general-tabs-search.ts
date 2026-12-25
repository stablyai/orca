import { translate } from '@/i18n/i18n'
import { createLocalizedCatalog } from '@/i18n/localized-catalog'
import type { SettingsSearchEntry } from '../search/settings-search'
import { translateSearchKeyword } from '../search/settings-search-keywords'

export const getGeneralAutoPinWorktreeChatsSearchEntry = createLocalizedCatalog(
  (): SettingsSearchEntry => ({
    title: translate('settings.general.autoPinWorktreeChats.title', 'Auto-pin chats in worktrees'),
    description: translate(
      'settings.general.autoPinWorktreeChats.description',
      'Pin chat tabs in Orca worktrees and always ask before closing them.'
    ),
    keywords: [
      ...translateSearchKeyword('auto.components.settings.general.search.5250cf0e48', 'pin'),
      ...translateSearchKeyword('auto.components.settings.general.search.867dddea41', 'pinned'),
      ...translateSearchKeyword('settings.general.search.keywords.tabs', 'tabs'),
      ...translateSearchKeyword('auto.components.settings.general.search.2a254b725e', 'tab'),
      ...translateSearchKeyword('components.settings.terminal.clipboard.search.chat', 'chat'),
      ...translateSearchKeyword('auto.components.settings.general.search.df10666259', 'worktree'),
      ...translateSearchKeyword('auto.components.settings.general.search.9f8558233a', 'confirm'),
      ...translateSearchKeyword('auto.components.settings.general.search.afa37a34e1', 'close'),
      ...translateSearchKeyword('settings.general.search.keywords.ask_before', 'ask before')
    ]
  })
)
