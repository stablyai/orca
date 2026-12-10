import { translate } from '@/i18n/i18n'
import { createLocalizedCatalog } from '@/i18n/localized-catalog'
import { translateSearchKeyword } from '../search/settings-search-keywords'

export const ACCOUNTS_KIRO_SECTION_ID = 'accounts-kiro'

export const getAccountsKiroSearchEntries = createLocalizedCatalog(() => [
  {
    targetSectionId: ACCOUNTS_KIRO_SECTION_ID,
    title: translate('auto.components.settings.accounts.search.kiro.title', 'Kiro usage'),
    description: translate(
      'auto.components.settings.accounts.search.kiro.description',
      'Monthly credits read from your Kiro CLI or Kiro IDE sign-in on this computer.'
    ),
    keywords: [
      ...translateSearchKeyword('auto.components.settings.accounts.search.kiro.kw.kiro', 'kiro'),
      ...translateSearchKeyword(
        'auto.components.settings.accounts.search.kiro.kw.credits',
        'credits'
      ),
      ...translateSearchKeyword(
        'auto.components.settings.accounts.search.cursor.kw.usage',
        'usage'
      ),
      ...translateSearchKeyword(
        'auto.components.settings.accounts.search.cursor.kw.statusBar',
        'status bar'
      ),
      // Keeps the English title phrase findable after the title is translated.
      ...translateSearchKeyword('auto.components.settings.accounts.search.kiro.title', 'Kiro usage')
    ]
  }
])
