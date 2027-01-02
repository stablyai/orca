import type { SettingsSearchEntry } from '../search/settings-search'
import { translate } from '@/i18n/i18n'
import { searchKeywords } from '../search/settings-search-keywords'
import { createLocalizedCatalog } from '@/i18n/localized-catalog'

export const ACCOUNTS_RADIUS_SECTION_ID = 'accounts-radius'

export const getAccountsRadiusSearchEntries = createLocalizedCatalog(() => [
  {
    targetSectionId: ACCOUNTS_RADIUS_SECTION_ID,
    title: translate('auto.components.settings.accounts.search.radius.title', 'Radius'),
    description: translate(
      'auto.components.settings.accounts.search.radius.description',
      'See the credit balance and month-to-date spend of Pi’s Radius sign-in in the status bar.'
    ),
    keywords: searchKeywords([
      ['auto.components.settings.accounts.search.radius.kw.radius', 'radius'],
      ['auto.components.settings.accounts.search.radius.kw.pi', 'pi'],
      ['auto.components.settings.accounts.search.radius.kw.balance', 'balance'],
      ['auto.components.settings.accounts.search.radius.kw.credits', 'credits'],
      ['auto.components.settings.accounts.search.radius.kw.spend', 'spend'],
      ['auto.components.settings.accounts.search.86edc96bc9', 'status bar'],
      [
        'auto.components.settings.RadiusAccountsSection.balanceDescription',
        'Live credit balance for the Radius account Pi is signed in to.'
      ]
    ])
  }
])

const RADIUS_ROW_SEARCH_KEYWORDS = ['radius', 'pi', 'balance', 'credits', 'spend', 'usage']

/** Balance row filter; never add it to getAccountsPaneSearchEntries (duplicate global result). */
export const getAccountsRadiusBalanceRowSearchEntry = createLocalizedCatalog(
  (): SettingsSearchEntry => ({
    title: translate(
      'auto.components.settings.RadiusAccountsSection.balanceTitle',
      'Account balance'
    ),
    description: translate(
      'auto.components.settings.RadiusAccountsSection.balanceDescription',
      'Live credit balance for the Radius account Pi is signed in to.'
    ),
    keywords: RADIUS_ROW_SEARCH_KEYWORDS
  })
)
