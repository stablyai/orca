import type { SettingsSearchEntry } from '../search/settings-search'
import { translate } from '@/i18n/i18n'
import { translateSearchKeyword } from '../search/settings-search-keywords'
import { createLocalizedCatalog } from '@/i18n/localized-catalog'

export const ACCOUNTS_DEEPSEEK_SECTION_ID = 'accounts-deepseek'

export const getAccountsDeepSeekEntriesByKey = createLocalizedCatalog(() => ({
  deepSeekApi: {
    targetSectionId: ACCOUNTS_DEEPSEEK_SECTION_ID,
    title: translate('auto.components.settings.accounts.search.deepseek.title', 'DeepSeek API'),
    description: translate(
      'auto.components.settings.accounts.search.deepseek.description',
      'Track your DeepSeek API prepaid balance in the status bar and on mobile.'
    ),
    keywords: [
      ...translateSearchKeyword(
        'auto.components.settings.accounts.search.deepseek.kw.deepseek',
        'deepseek'
      ),
      ...translateSearchKeyword('auto.components.settings.accounts.search.deepseek.kw.dsh', 'dsh'),
      ...translateSearchKeyword(
        'auto.components.settings.accounts.search.deepseek.kw.balance',
        'balance'
      ),
      ...translateSearchKeyword('auto.components.settings.accounts.search.3a9b6d2c4e', 'api key'),
      ...translateSearchKeyword(
        'auto.components.settings.accounts.search.86edc96bc9',
        'status bar'
      ),
      // The balance row has no global result of its own; its copy finds this provider entry.
      ...translateSearchKeyword(
        'auto.components.settings.DeepSeekAccountsSection.balanceTitle',
        'Account balance'
      ),
      ...translateSearchKeyword(
        'auto.components.settings.DeepSeekAccountsSection.balanceDescription',
        'Live prepaid balance for the linked DeepSeek API account.'
      )
    ]
  }
}))

export const getAccountsDeepSeekSearchEntries = createLocalizedCatalog(() =>
  Object.values(getAccountsDeepSeekEntriesByKey())
)

// Rows reuse the provider entry's localized keywords so the row filter agrees with global search.
export const getDeepSeekRowSearchKeywords = createLocalizedCatalog(() => [
  ...getAccountsDeepSeekEntriesByKey().deepSeekApi.keywords,
  'credits',
  'usage'
])

/** Balance row filter; never add it to getAccountsPaneSearchEntries (duplicate global result). */
export const getAccountsDeepSeekBalanceRowSearchEntry = createLocalizedCatalog(
  (): SettingsSearchEntry => ({
    title: translate(
      'auto.components.settings.DeepSeekAccountsSection.balanceTitle',
      'Account balance'
    ),
    description: translate(
      'auto.components.settings.DeepSeekAccountsSection.balanceDescription',
      'Live prepaid balance for the linked DeepSeek API account.'
    ),
    keywords: getDeepSeekRowSearchKeywords()
  })
)
