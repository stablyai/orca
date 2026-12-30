import { translate } from '@/i18n/i18n'
import { createLocalizedCatalog } from '@/i18n/localized-catalog'
import { searchKeywords } from '../search/settings-search-keywords'

export const getAccountsGeminiSearchEntries = createLocalizedCatalog(() => [
  {
    title: translate(
      'auto.components.settings.accounts.search.d819755b02',
      'Use Gemini CLI credentials'
    ),
    description: translate(
      'auto.components.settings.accounts.search.bada4a3218',
      'Sign in to Google with OAuth credentials from your local Gemini CLI.'
    ),
    keywords: searchKeywords([
      ['auto.components.settings.accounts.search.e8e1ff3887', 'gemini'],
      ['auto.components.settings.accounts.search.8630464352', 'cli'],
      ['auto.components.settings.accounts.search.933deaf732', 'oauth'],
      ['auto.components.settings.accounts.search.7118d2f908', 'credentials'],
      ['auto.components.settings.accounts.search.b7c2cee442', 'experimental'],
      ['auto.components.settings.accounts.search.e949b08ffb', 'rate limit'],
      ['auto.components.settings.accounts.search.86edc96bc9', 'status bar']
    ])
  }
])
