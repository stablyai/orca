import type { SettingsSearchEntry } from '../search/settings-search'
import { translate } from '@/i18n/i18n'
import { translateSearchKeyword } from '../search/settings-search-keywords'
import { createLocalizedCatalog } from '@/i18n/localized-catalog'

export const ACCOUNTS_OPENROUTER_SECTION_ID = 'accounts-openrouter'

export const getAccountsOpenRouterSearchEntries = createLocalizedCatalog(() => [
  {
    targetSectionId: ACCOUNTS_OPENROUTER_SECTION_ID,
    title: translate('auto.components.settings.accounts.search.openrouter.title', 'OpenRouter'),
    description: translate(
      'auto.components.settings.accounts.search.openrouter.description',
      'Track your OpenRouter credit balance and key budget in the status bar and on mobile.'
    ),
    keywords: [
      ...translateSearchKeyword(
        'auto.components.settings.accounts.search.openrouter.kw.openrouter',
        'openrouter'
      ),
      ...translateSearchKeyword(
        'auto.components.settings.accounts.search.openrouter.kw.credits',
        'credits'
      ),
      ...translateSearchKeyword(
        'auto.components.settings.accounts.search.openrouter.kw.balance',
        'balance'
      ),
      ...translateSearchKeyword(
        'auto.components.settings.accounts.search.openrouter.kw.budget',
        'budget'
      ),
      ...translateSearchKeyword('auto.components.settings.accounts.search.3a9b6d2c4e', 'api key'),
      ...translateSearchKeyword(
        'auto.components.settings.accounts.search.86edc96bc9',
        'status bar'
      ),
      // The balance row has no global result of its own; its copy finds this provider entry.
      ...translateSearchKeyword(
        'auto.components.settings.OpenRouterAccountsSection.balanceTitle',
        'Credit balance'
      ),
      ...translateSearchKeyword(
        'auto.components.settings.OpenRouterAccountsSection.balanceDescription',
        'Live credit balance and spend cap for the linked OpenRouter key.'
      )
    ]
  }
])

export const OPENROUTER_ROW_SEARCH_KEYWORDS = [
  'openrouter',
  'api key',
  'balance',
  'credits',
  'budget',
  'usage',
  'status bar'
]

/** Balance row filter; never add it to getAccountsPaneSearchEntries (duplicate global result). */
export const getAccountsOpenRouterBalanceRowSearchEntry = createLocalizedCatalog(
  (): SettingsSearchEntry => ({
    title: translate(
      'auto.components.settings.OpenRouterAccountsSection.balanceTitle',
      'Credit balance'
    ),
    description: translate(
      'auto.components.settings.OpenRouterAccountsSection.balanceDescription',
      'Live credit balance and spend cap for the linked OpenRouter key.'
    ),
    keywords: OPENROUTER_ROW_SEARCH_KEYWORDS
  })
)
