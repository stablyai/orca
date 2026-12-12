import type { SettingsSearchEntry } from '../search/settings-search'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import { searchKeywordTranslator } from '../search/settings-search-keywords'

export function getApiKeysPaneSearchEntries(t: Translate = translate): SettingsSearchEntry[] {
  const keyword = searchKeywordTranslator(t)
  return [
    {
      title: t('settings.apiKeys.title', 'API keys'),
      description: t(
        'settings.apiKeys.description',
        'Keys your agents can use through Orca without seeing them.'
      ),
      keywords: [
        ...keyword('settings.apiKeys.search.token', 'token'),
        ...keyword('settings.apiKeys.search.secret', 'secret'),
        ...keyword('settings.apiKeys.search.credential', 'credential'),
        ...keyword('settings.apiKeys.search.env', 'environment variable')
      ]
    }
  ]
}
