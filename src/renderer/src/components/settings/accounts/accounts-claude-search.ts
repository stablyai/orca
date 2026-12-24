import { translate } from '@/i18n/i18n'
import { createLocalizedCatalog } from '@/i18n/localized-catalog'
import { translateSearchKeyword } from '../search/settings-search-keywords'
import { getRunningSessionSwitchSearchEntries } from './running-session-switch-search'

export const getAccountsClaudeSearchEntries = createLocalizedCatalog(() => [
  {
    title: translate('auto.components.settings.accounts.search.be3a748ebb', 'Claude accounts'),
    description: translate(
      'auto.components.settings.accounts.search.dd75a73991',
      'Switch Claude accounts and keep your chat history.'
    ),
    keywords: [
      ...translateSearchKeyword('auto.components.settings.accounts.search.e14049e1a8', 'claude'),
      ...translateSearchKeyword('auto.components.settings.accounts.search.06662af91e', 'account'),
      ...translateSearchKeyword('auto.components.settings.accounts.search.5b3f18ef4a', 'switch'),
      ...translateSearchKeyword('auto.components.settings.accounts.search.8b06729e0f', 'active'),
      ...translateSearchKeyword(
        'auto.components.settings.accounts.search.e949b08ffb',
        'rate limit'
      ),
      ...translateSearchKeyword(
        'auto.components.settings.accounts.search.86edc96bc9',
        'status bar'
      ),
      ...translateSearchKeyword('auto.components.settings.accounts.search.c759741d77', 'quota'),
      ...translateSearchKeyword('auto.components.settings.accounts.search.f2d666a886', 'optional')
    ]
  },
  {
    ...getRunningSessionSwitchSearchEntries().claude,
    targetSectionId: 'accounts-claude-terminals'
  },
  {
    targetSectionId: 'accounts-claude-polling',
    title: translate('accounts.claude.oauthUsage.title', 'Check Claude usage'),
    description: translate(
      'accounts.claude.oauthUsage.description',
      'Use your Claude Code login to check usage, credits and inactive accounts. Turn off for terminal readings only.'
    ),
    keywords: [
      ...translateSearchKeyword('auto.components.settings.accounts.search.e14049e1a8', 'claude'),
      ...translateSearchKeyword(
        'auto.components.settings.accounts.search.cursor.kw.usage',
        'usage'
      ),
      ...translateSearchKeyword('auto.components.settings.accounts.search.933deaf732', 'oauth'),
      // From the former title, "Claude usage polling".
      ...translateSearchKeyword(
        'auto.components.settings.accounts.search.claudePolling',
        'polling'
      ),
      ...translateSearchKeyword(
        'auto.components.settings.accounts.search.7118d2f908',
        'credentials'
      ),
      ...translateSearchKeyword(
        'auto.components.settings.accounts.search.e949b08ffb',
        'rate limit'
      ),
      ...translateSearchKeyword('auto.components.settings.accounts.search.86edc96bc9', 'status bar')
    ]
  },
  {
    title: translate('accounts.claude.autoSwitch.title', 'Automatically switch account at limit'),
    description: translate(
      'accounts.claude.autoSwitch.description',
      'When the selected Claude account reaches the threshold, Orca selects your next signed-in account that is still below it.'
    ),
    keywords: [
      ...translateSearchKeyword('auto.components.settings.accounts.search.e14049e1a8', 'claude'),
      ...translateSearchKeyword('auto.components.settings.accounts.search.5b3f18ef4a', 'switch'),
      ...translateSearchKeyword('accounts.claude.autoSwitch.keyword.limit', 'limit'),
      ...translateSearchKeyword('accounts.claude.autoSwitch.keyword.automatic', 'automatic'),
      ...translateSearchKeyword('auto.components.settings.accounts.search.06662af91e', 'account'),
      ...translateSearchKeyword(
        'auto.components.settings.accounts.search.cursor.kw.usage',
        'usage'
      ),
      ...translateSearchKeyword('accounts.claude.autoSwitch.keyword.threshold', 'threshold')
    ]
  }
])
