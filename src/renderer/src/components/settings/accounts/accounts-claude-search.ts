import { translate } from '@/i18n/i18n'
import { createLocalizedCatalog } from '@/i18n/localized-catalog'
import { translateSearchKeyword } from '../search/settings-search-keywords'

export const getAccountsClaudeSearchEntries = createLocalizedCatalog(() => [
  {
    title: translate('auto.components.settings.accounts.search.be3a748ebb', 'Claude accounts'),
    description: translate(
      'auto.components.settings.accounts.search.dd75a73991',
      'Optional account switching for Claude while preserving shared chat context.'
    ),
    keywords: [
      ...translateSearchKeyword('auto.components.settings.accounts.search.e14049e1a8', 'claude'),
      ...translateSearchKeyword('auto.components.settings.accounts.search.06662af91e', 'account'),
      ...translateSearchKeyword('auto.components.settings.accounts.search.5b3f18ef4a', 'switch'),
      ...translateSearchKeyword('auto.components.settings.accounts.search.8b06729e0f', 'active'),
      ...translateSearchKeyword(
        'auto.components.settings.accounts.search.86edc96bc9',
        'status bar'
      ),
      ...translateSearchKeyword('auto.components.settings.accounts.search.c759741d77', 'quota'),
      ...translateSearchKeyword('auto.components.settings.accounts.search.f2d666a886', 'optional')
    ]
  },
  {
    title: translate('accounts.claude.autoSwitch.title', 'Switch accounts automatically'),
    description: translate(
      'accounts.claude.autoSwitch.description',
      'When the active account reaches its threshold, switch to the account with the highest priority that is still under its own threshold. Accounts with equal priority are ranked by most quota left. Disable or rank accounts in their rows.'
    ),
    keywords: [
      ...translateSearchKeyword('auto.components.settings.accounts.search.e14049e1a8', 'claude'),
      ...translateSearchKeyword('auto.components.settings.accounts.search.06662af91e', 'account'),
      ...translateSearchKeyword('auto.components.settings.accounts.search.5b3f18ef4a', 'switch')
    ]
  },
  {
    title: translate(
      'accounts.claude.switchSessions.settingTitle',
      'When you switch accounts while Claude is running in terminals'
    ),
    description: translate(
      'accounts.claude.switchSessions.settingDescription',
      'Idle sessions resume automatically on the new account. Busy sessions stay running with an option to restart.'
    ),
    keywords: [
      ...translateSearchKeyword('auto.components.settings.accounts.search.e14049e1a8', 'claude'),
      ...translateSearchKeyword('auto.components.settings.accounts.search.5b3f18ef4a', 'switch'),
      ...translateSearchKeyword('accounts.claude.switchSessions.keyword.restart', 'restart'),
      ...translateSearchKeyword('accounts.claude.switchSessions.keyword.running', 'running')
    ]
  }
])
