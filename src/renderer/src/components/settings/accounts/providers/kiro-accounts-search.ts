import { translate } from '@/i18n/i18n'
import { createLocalizedCatalog } from '@/i18n/localized-catalog'
import { searchKeywords } from '../../search/settings-search-keywords'

export const KIRO_ACCOUNTS_SECTION_ID = 'accounts-kiro'

export const getAccountsKiroSearchEntries = createLocalizedCatalog(() => [
  {
    targetSectionId: KIRO_ACCOUNTS_SECTION_ID,
    title: translate('accounts.kiro.searchTitle', 'Kiro account'),
    description: translate(
      'accounts.kiro.searchDescription',
      'Kiro CLI sign-in used by Kiro chats.'
    ),
    keywords: searchKeywords([
      ['accounts.kiro.search.kiro', 'kiro'],
      ['accounts.kiro.search.cli', 'kiro-cli'],
      ['accounts.kiro.search.signIn', 'sign in'],
      // Keeps the English title phrase findable after the title is translated.
      ['accounts.kiro.searchTitle', 'Kiro account']
    ])
  }
])
