import { translate } from '@/i18n/i18n'
import { createLocalizedCatalog } from '@/i18n/localized-catalog'
import { translateSearchKeyword } from '../search/settings-search-keywords'

export const getAccountsCommandCodeSearchEntries = createLocalizedCatalog(() => [
  {
    title: translate('auto.components.settings.accounts.search.commandCode.title', 'Command Code'),
    description: translate(
      'auto.components.settings.accounts.search.commandCode.description',
      'Save a Command Code API key, or sign in with the Command Code CLI, to see plan usage and credits below.'
    ),
    keywords: [
      ...translateSearchKeyword(
        'auto.components.settings.accounts.search.commandCode.kw.name',
        'command code'
      ),
      ...translateSearchKeyword(
        'auto.components.settings.accounts.search.commandCode.kw.key',
        'api key'
      ),
      ...translateSearchKeyword(
        'auto.components.settings.accounts.search.commandCode.kw.usage',
        'usage'
      ),
      ...translateSearchKeyword(
        'auto.components.settings.accounts.search.commandCode.kw.credits',
        'credits'
      )
    ]
  }
])
