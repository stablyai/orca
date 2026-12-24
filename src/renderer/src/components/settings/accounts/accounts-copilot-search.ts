import { translate } from '@/i18n/i18n'
import { createLocalizedCatalog } from '@/i18n/localized-catalog'
import { searchKeywords } from '../search/settings-search-keywords'

export const ACCOUNTS_COPILOT_SECTION_ID = 'accounts-copilot'

export const getAccountsCopilotSearchEntries = createLocalizedCatalog(() => [
  {
    targetSectionId: ACCOUNTS_COPILOT_SECTION_ID,
    title: translate(
      'auto.components.settings.accounts.search.copilot.title',
      'GitHub Copilot usage'
    ),
    description: translate(
      'auto.components.settings.accounts.search.copilot.description',
      'AI credits read from your Copilot CLI sign-in on this computer.'
    ),
    keywords: searchKeywords([
      ['auto.components.settings.accounts.search.copilot.kw.copilot', 'copilot'],
      ['auto.components.settings.accounts.search.copilot.kw.github', 'github'],
      ['auto.components.settings.accounts.search.copilot.kw.aic', 'aic'],
      ['auto.components.settings.accounts.search.copilot.kw.credits', 'ai credits'],
      ['auto.components.settings.accounts.search.cursor.kw.usage', 'usage'],
      ['auto.components.settings.accounts.search.cursor.kw.statusBar', 'status bar'],
      // Keeps the English title phrase findable after the title is translated.
      ['auto.components.settings.accounts.search.copilot.title', 'GitHub Copilot usage']
    ])
  }
])
