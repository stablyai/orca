import { translate } from '@/i18n/i18n'
import { searchKeywords } from './search/settings-search-keywords'
import { createLocalizedCatalog } from '@/i18n/localized-catalog'

export const getAccountsOllamaSearchEntries = createLocalizedCatalog(() => [
  {
    title: translate('auto.components.settings.accounts.search.ollama.title', 'Ollama Cloud'),
    description: translate(
      'auto.components.settings.accounts.search.ollama.description',
      'Track Ollama cloud subscription usage. Save the API key from ollama.com.'
    ),
    keywords: searchKeywords([
      ['auto.components.settings.accounts.search.ollama.kw.ollama', 'ollama'],
      ['auto.components.settings.accounts.search.ollama.kw.cloud', 'cloud'],
      ['auto.components.settings.accounts.search.ollama.kw.usage', 'usage'],
      ['auto.components.settings.accounts.search.ollama.kw.rateLimit', 'rate limit']
    ])
  }
])
