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
  },
  {
    title: translate(
      'accounts.claude.usageLimitSwitch.title',
      'Switch accounts when Claude reaches a usage limit'
    ),
    description: translate(
      'accounts.claude.usageLimitSwitch.description',
      'Selects the saved account whose weekly limit resets soonest once the current one runs out of its 5-hour or weekly usage.'
    ),
    keywords: [
      ...translateSearchKeyword('auto.components.settings.accounts.search.e14049e1a8', 'claude'),
      ...translateSearchKeyword('auto.components.settings.accounts.search.06662af91e', 'account'),
      ...translateSearchKeyword('auto.components.settings.accounts.search.5b3f18ef4a', 'switch'),
      ...translateSearchKeyword('accounts.claude.usageLimitSwitch.keyword.automatic', 'automatic'),
      ...translateSearchKeyword('accounts.claude.usageLimitSwitch.keyword.limit', 'limit')
    ]
  }
])
