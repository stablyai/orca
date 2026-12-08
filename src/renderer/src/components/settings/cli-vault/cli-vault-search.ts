import type { SettingsSearchEntry } from '../search/settings-search'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import { searchKeywordTranslator } from '../search/settings-search-keywords'

export function getCliVaultPaneSearchEntries(t: Translate = translate): SettingsSearchEntry[] {
  const keyword = searchKeywordTranslator(t)
  return [
    {
      title: t('settings.cliVault.title', 'CLI vault & shield'),
      description: t(
        'settings.cliVault.description',
        'Sealed CLI credentials, OAuth logins, and OS sandbox isolation for agents.'
      ),
      keywords: [
        ...keyword('settings.cliVault.search.cli', 'cli'),
        ...keyword('settings.cliVault.search.oauth', 'oauth'),
        ...keyword('settings.cliVault.search.vault', 'vault'),
        ...keyword('settings.cliVault.search.sandbox', 'sandbox'),
        ...keyword('settings.cliVault.search.shield', 'shield')
      ]
    }
  ]
}
