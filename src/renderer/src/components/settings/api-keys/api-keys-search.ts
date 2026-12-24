import type { SettingsSearchEntry } from '../search/settings-search'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import { searchKeywords } from '../search/settings-search-keywords'

export function getApiKeysPaneSearchEntries(t: Translate = translate): SettingsSearchEntry[] {
  return [
    {
      title: t('settings.apiKeys.title', 'API keys'),
      description: t(
        'settings.apiKeys.description',
        'Keys your agents can use through Orca without seeing them.'
      ),
      keywords: searchKeywords(
        [
          ['settings.apiKeys.search.token', 'token'],
          ['settings.apiKeys.search.secret', 'secret'],
          ['settings.apiKeys.search.credential', 'credential'],
          ['settings.apiKeys.search.env', 'environment variable']
        ],
        t
      )
    }
  ]
}
