import type { SettingsSearchEntry } from '../search/settings-search'
import { searchKeywords } from '../search/settings-search-keywords'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'

export function getTerminalExternalAppSearchEntry(t: Translate = translate): SettingsSearchEntry {
  return {
    title: t('settings.terminal.externalApp.title', 'Open new terminals in'),
    description: t(
      'settings.terminal.externalApp.description',
      'Choose whether New Terminal opens in Orca or launches an external terminal app.'
    ),
    keywords: searchKeywords(
      [
        ['settings.terminal.externalApp.kw.external', 'external terminal'],
        ['settings.terminal.externalApp.kw.ghostty', 'ghostty'],
        ['settings.terminal.externalApp.kw.iterm', 'iterm2'],
        ['settings.terminal.externalApp.kw.wezterm', 'wezterm'],
        ['settings.terminal.externalApp.kw.alacritty', 'alacritty'],
        ['settings.terminal.externalApp.kw.kitty', 'kitty'],
        ['settings.terminal.externalApp.kw.windowsTerminal', 'windows terminal'],
        ['settings.terminal.externalApp.kw.cwd', 'cwd']
      ],
      t
    )
  }
}
