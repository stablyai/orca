import type { SettingsSearchEntry } from '../search/settings-search'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import { searchKeywordTranslator } from '../search/settings-search-keywords'

export function getApiKeysPaneSearchEntries(t: Translate = translate): SettingsSearchEntry[] {
  const translateSearchKeyword = searchKeywordTranslator(t)
  return [
    {
      title: t('settings.apiKeys.title', 'API keys'),
      description: t(
        'settings.apiKeys.description',
        'Keys your agents can use through Orca without seeing them.'
      ),
      keywords: [
        ...translateSearchKeyword('settings.apiKeys.search.token', 'token'),
        ...translateSearchKeyword('settings.apiKeys.search.secret', 'secret'),
        ...translateSearchKeyword('settings.apiKeys.search.credential', 'credential'),
        ...translateSearchKeyword('settings.apiKeys.search.env', 'environment variable')
      ]
    }
  ]
}
