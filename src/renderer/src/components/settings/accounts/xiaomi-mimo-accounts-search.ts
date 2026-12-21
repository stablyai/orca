import { translate } from '@/i18n/i18n'
import { createLocalizedCatalog } from '@/i18n/localized-catalog'
import { translateSearchKeyword, uniqueKeywords } from '../search/settings-search-keywords'

export const XIAOMI_MIMO_ACCOUNTS_SECTION_ID = 'accounts-xiaomi-mimo'

export const getAccountsXiaomiMimoRowKeywords = createLocalizedCatalog(() => ({
  cookie: [
    ...translateSearchKeyword(
      'auto.components.settings.accounts.search.xiaomiMimoProvider',
      'xiaomi mimo'
    ),
    ...translateSearchKeyword('auto.components.settings.accounts.search.61f7d1fcbe', 'cookie'),
    ...translateSearchKeyword('auto.components.settings.accounts.search.9c4e40cf6b', 'session'),
    ...translateSearchKeyword('auto.components.settings.accounts.search.e949b08ffb', 'rate limit'),
    ...translateSearchKeyword('auto.components.settings.accounts.search.86edc96bc9', 'status bar')
  ]
}))

export const getAccountsXiaomiMimoSearchEntries = createLocalizedCatalog(() => [
  {
    targetSectionId: XIAOMI_MIMO_ACCOUNTS_SECTION_ID,
    title: translate('accounts.xiaomiMimo.searchTitle', 'MiMo Token Plan Usage'),
    description: translate(
      'accounts.xiaomiMimo.searchDescription',
      'Paste your MiMo session cookie to show monthly and plan token usage in the status bar.'
    ),
    keywords: uniqueKeywords(getAccountsXiaomiMimoRowKeywords().cookie)
  }
])
