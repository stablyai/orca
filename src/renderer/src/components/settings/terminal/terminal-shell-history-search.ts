import type { SettingsSearchEntry } from '../search/settings-search'
import { searchKeywords } from '../search/settings-search-keywords'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'

export function getTerminalShellHistorySearchEntry(t: Translate = translate): SettingsSearchEntry {
  return {
    title: t(
      'auto.components.settings.terminal.history.scopeTitle',
      'Save shell history by workspace'
    ),
    description: t(
      'auto.components.settings.terminal.history.scopeDescription',
      'Applies to new Bash, zsh and fish sessions on macOS, Linux and WSL. Turn off for normal shell history.'
    ),
    keywords: searchKeywords(
      [
        ['auto.components.settings.terminal.history.search.shell', 'shell'],
        [
          'auto.components.settings.terminal.history.search.history',
          'history',
          { aliases: ['terminalScopeHistoryByWorktree', 'fish_history'] }
        ],
        ['auto.components.settings.terminal.history.search.workspace', 'workspace'],
        ['auto.components.settings.terminal.history.search.worktree', 'worktree'],
        ['auto.components.settings.terminal.history.search.reverseSearch', 'reverse search'],
        [
          'auto.components.settings.terminal.history.search.autosuggestions',
          'autosuggestions',
          { aliases: ['zsh-autosuggestions'] }
        ],
        ['auto.components.settings.terminal.history.search.shared', 'shared'],
        ['auto.components.settings.terminal.history.search.isolated', 'isolated'],
        ['auto.components.settings.terminal.history.search.arrowUp', 'Arrow Up'],
        ['auto.components.settings.terminal.history.search.ctrlR', 'Ctrl+R'],
        ['auto.components.settings.terminal.history.search.histfile', 'HISTFILE'],
        ['auto.components.settings.terminal.history.search.zsh', 'zsh'],
        ['auto.components.settings.terminal.history.search.bash', 'bash'],
        ['auto.components.settings.terminal.history.search.fish', 'fish']
      ],
      t
    )
  }
}
