import { translate } from '@/i18n/i18n'
import { createLocalizedCatalog } from '@/i18n/localized-catalog'
import { translateSearchKeyword } from '../search/settings-search-keywords'

export const ACCOUNTS_COPILOT_SECTION_ID = 'accounts-copilot'

export const getAccountsCopilotEntriesByKey = createLocalizedCatalog(() => ({
  usage: {
    targetSectionId: ACCOUNTS_COPILOT_SECTION_ID,
    title: translate(
      'auto.components.settings.accounts.search.copilot.title',
      'GitHub Copilot usage'
    ),
    description: translate(
      'auto.components.settings.accounts.search.copilot.description',
      'AI credits read from your Copilot CLI sign-in on this computer.'
    ),
    keywords: [
      ...translateSearchKeyword(
        'auto.components.settings.accounts.search.copilot.kw.copilot',
        'copilot'
      ),
      ...translateSearchKeyword(
        'auto.components.settings.accounts.search.copilot.kw.github',
        'github'
      ),
      ...translateSearchKeyword('auto.components.settings.accounts.search.copilot.kw.aic', 'aic'),
      ...translateSearchKeyword(
        'auto.components.settings.accounts.search.copilot.kw.credits',
        'ai credits'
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
      ...translateSearchKeyword(
        'auto.components.settings.accounts.search.copilot.title',
        'GitHub Copilot usage'
      )
    ]
  }
}))

export const getAccountsCopilotSearchEntries = createLocalizedCatalog(() =>
  Object.values(getAccountsCopilotEntriesByKey())
)
