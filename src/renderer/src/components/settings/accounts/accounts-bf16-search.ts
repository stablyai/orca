import { translate } from '@/i18n/i18n'
import { createLocalizedCatalog } from '@/i18n/localized-catalog'
import type { SettingsSearchEntry } from '../search/settings-search'
import { searchKeywords } from '../search/settings-search-keywords'

export const ACCOUNTS_BF16_SECTION_ID = 'accounts-bf16'

export const getAccountsBf16SearchEntries = createLocalizedCatalog(() => [
  {
    targetSectionId: ACCOUNTS_BF16_SECTION_ID,
    title: translate('auto.components.settings.accounts.search.bf16.title', 'bf16.ai'),
    description: translate(
      'auto.components.settings.accounts.search.bf16.description',
      'Track your bf16.ai prepaid USD balance in the status bar and on mobile.'
    ),
    keywords: searchKeywords([
      ['auto.components.settings.accounts.search.bf16.kw.bf16', 'bf16'],
      ['auto.components.settings.accounts.search.bf16.kw.bf16ai', 'bf16.ai'],
      ['auto.components.settings.accounts.search.bf16.kw.balance', 'balance'],
      ['auto.components.stats.stats.search.d6e9f0a1b2', 'credits'],
      ['auto.components.settings.accounts.search.bf16.kw.concurrency', 'concurrency'],
      ['auto.components.settings.accounts.search.cursor.kw.usage', 'usage'],
      ['auto.components.settings.accounts.search.3a9b6d2c4e', 'api key'],
      ['auto.components.settings.accounts.search.86edc96bc9', 'status bar'],
      // The balance row has no global result of its own; its copy finds this provider entry.
      ['auto.components.settings.Bf16AccountsSection.balanceTitle', 'Account balance'],
      [
        'auto.components.settings.Bf16AccountsSection.balanceDescription',
        'Live prepaid USD balance for the linked bf16.ai API account.'
      ]
    ])
  }
])

export const BF16_ROW_SEARCH_KEYWORDS = [
  'bf16',
  'bf16.ai',
  'api key',
  'balance',
  'credits',
  'concurrency',
  'usage',
  'status bar'
]

/** Balance row filter; never add it to getAccountsPaneSearchEntries (duplicate global result). */
export const getAccountsBf16BalanceRowSearchEntry = createLocalizedCatalog(
  (): SettingsSearchEntry => ({
    title: translate(
      'auto.components.settings.Bf16AccountsSection.balanceTitle',
      'Account balance'
    ),
    description: translate(
      'auto.components.settings.Bf16AccountsSection.balanceDescription',
      'Live prepaid USD balance for the linked bf16.ai API account.'
    ),
    keywords: BF16_ROW_SEARCH_KEYWORDS
  })
)
