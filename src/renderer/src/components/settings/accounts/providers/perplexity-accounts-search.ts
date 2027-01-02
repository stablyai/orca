import { translate } from '@/i18n/i18n'
import { createLocalizedCatalog } from '@/i18n/localized-catalog'
import { searchKeywords } from '../../search/settings-search-keywords'

export const PERPLEXITY_ACCOUNTS_SECTION_ID = 'accounts-perplexity'

export const getAccountsPerplexitySearchEntries = createLocalizedCatalog(() => [
  {
    targetSectionId: PERPLEXITY_ACCOUNTS_SECTION_ID,
    title: translate('accounts.perplexity.searchTitle', 'Perplexity Usage'),
    description: translate(
      'accounts.perplexity.searchDescription',
      'Subscription quota from the perplexity CLI sign-in.'
    ),
    keywords: searchKeywords([
      ['auto.components.settings.appearance.search.perplexity', 'perplexity'],
      ['auto.components.settings.accounts.search.e949b08ffb', 'rate limit'],
      ['auto.components.settings.accounts.search.86edc96bc9', 'status bar']
    ])
  }
])
