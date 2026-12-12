import { translate } from '@/i18n/i18n'
import { createLocalizedCatalog } from '@/i18n/localized-catalog'
import { translateSearchKeyword } from '../search/settings-search-keywords'

export const getAccountsGeminiEntriesByKey = createLocalizedCatalog(() => ({
  cliCredentials: {
    title: translate(
      'auto.components.settings.accounts.search.d819755b02',
      'Use Gemini CLI credentials'
    ),
    description: translate(
      'auto.components.settings.accounts.search.bada4a3218',
      'Extracts OAuth credentials from your local Gemini CLI installation to authenticate with Google.'
    ),
    keywords: [
      ...translateSearchKeyword('auto.components.settings.accounts.search.e8e1ff3887', 'gemini'),
      ...translateSearchKeyword('auto.components.settings.accounts.search.8630464352', 'cli'),
      ...translateSearchKeyword('auto.components.settings.accounts.search.933deaf732', 'oauth'),
      ...translateSearchKeyword(
        'auto.components.settings.accounts.search.7118d2f908',
        'credentials'
      ),
      ...translateSearchKeyword(
        'auto.components.settings.accounts.search.b7c2cee442',
        'experimental'
      ),
      ...translateSearchKeyword(
        'auto.components.settings.accounts.search.e949b08ffb',
        'rate limit'
      ),
      ...translateSearchKeyword('auto.components.settings.accounts.search.86edc96bc9', 'status bar')
    ]
  }
}))

export const getAccountsGeminiSearchEntries = createLocalizedCatalog(() =>
  Object.values(getAccountsGeminiEntriesByKey())
)
