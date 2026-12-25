import type { SettingsSearchEntry } from '../search/settings-search'
import { searchKeywords } from '../search/settings-search-keywords'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'

export function getTerminalDefaultShellSearchEntry(t: Translate = translate): SettingsSearchEntry {
  return {
    title: t('auto.components.settings.TerminalPane.9589abc009', 'Default shell'),
    description: t(
      'auto.components.settings.TerminalPane.1c29734248',
      'Shell used for new terminal panes'
    ),
    keywords: searchKeywords(
      [
        ['auto.components.settings.TerminalPane.a909136b3f', 'shell'],
        ['auto.components.settings.TerminalPane.81694f1584', 'terminal'],
        ['auto.components.settings.TerminalPane.0cbe5ad727', 'fish'],
        ['auto.components.settings.TerminalPane.c9bc93d343', 'zsh'],
        ['auto.components.settings.TerminalPane.17ad899ba4', 'bash'],
        ['auto.components.settings.TerminalPane.d469840b75', 'nushell'],
        ['auto.components.settings.TerminalPane.ddc72a4860', 'default'],
        ['auto.components.settings.TerminalPane.af893aa433', 'arguments'],
        ['auto.components.settings.TerminalPane.44f8a56f66', 'args'],
        ['auto.components.settings.TerminalPane.4faf688f78', 'login'],
        ['auto.components.settings.TerminalPane.73c211e979', 'wrapper'],
        ['auto.components.settings.TerminalPane.c2ddb189e7', 'rcfile']
      ],
      t
    )
  }
}
