import { translate } from '@/i18n/i18n'
import { createLocalizedCatalog } from '@/i18n/localized-catalog'
import { translateSearchKeyword } from '../search/settings-search-keywords'

export const GEMINI_ACCOUNTS_SECTION_ID = 'accounts-gemini'

export const getAccountsGeminiSearchEntries = createLocalizedCatalog(() => [
  {
    targetSectionId: GEMINI_ACCOUNTS_SECTION_ID,
    title: translate('auto.components.settings.AccountsPane.0c64dc2a64', 'Gemini CLI'),
    description: translate(
      'auto.components.settings.AccountsPane.d676c41fc6',
      'Extracts OAuth credentials from your local Gemini CLI installation to authenticate with Google. This uses credentials issued to the Gemini CLI app, not Orca. May break if Google updates the CLI. Use at your own risk.'
    ),
    keywords: [
      ...translateSearchKeyword('auto.components.settings.accounts.search.gemini', 'gemini'),
      ...translateSearchKeyword('auto.components.settings.accounts.search.cli', 'cli'),
      ...translateSearchKeyword('auto.components.settings.accounts.search.oauth', 'oauth'),
      ...translateSearchKeyword(
        'auto.components.settings.accounts.search.credentials',
        'credentials'
      ),
      ...translateSearchKeyword(
        'auto.components.settings.accounts.search.e949b08ffb',
        'rate limit'
      ),
      ...translateSearchKeyword('auto.components.settings.accounts.search.86edc96bc9', 'status bar')
    ]
  }
])
