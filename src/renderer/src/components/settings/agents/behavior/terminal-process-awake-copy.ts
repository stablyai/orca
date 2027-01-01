import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import { searchKeywords } from '../../search/settings-search-keywords'

export const TERMINAL_PROCESS_AWAKE_SEARCH_ENTRY_ID = 'keep-awake-while-terminal-processes-run'

export function getTerminalProcessAwakeTitle(t: Translate = translate): string {
  return t('settings.keepAwakeTerminalProcesses.title', 'Keep awake while terminal processes run')
}

export function getTerminalProcessAwakeDescription(t: Translate = translate): string {
  return t(
    'settings.keepAwakeTerminalProcesses.description',
    'Prevent idle sleep while active commands or background processes run in local Orca terminals. Idle shells will not keep this computer awake.'
  )
}

export function getTerminalProcessAwakeMenuLabel(t: Translate = translate): string {
  return t('settings.keepAwakeTerminalProcesses.menuLabel', 'While terminal processes run')
}

export function getTerminalProcessAwakeMenuDescription(t: Translate = translate): string {
  return t(
    'settings.keepAwakeTerminalProcesses.menuDescription',
    'Stay awake for active terminal processes'
  )
}

export function getTerminalProcessAwakeSearchKeywords(t?: Translate): string[] {
  return searchKeywords(
    [
      ['settings.chat.providers.searchTerminal', 'terminal'],
      ['settings.keepAwakeTerminalProcesses.keywordProcess', 'process'],
      ['settings.keepAwakeTerminalProcesses.keywordProcesses', 'processes'],
      ['settings.keepAwakeTerminalProcesses.keywordCommand', 'command'],
      ['settings.keepAwakeTerminalProcesses.keywordBackground', 'background'],
      ['auto.components.settings.agents.search.66b6b82eb4', 'awake'],
      ['auto.components.settings.agents.search.dbc8aca6b0', 'sleep'],
      ['auto.components.settings.agents.search.845ad9128a', 'power'],
      ['auto.components.settings.agents.search.48f84d10f1', 'running']
    ],
    t
  )
}

export function getTerminalProcessAwakeSearchEntry() {
  return {
    title: getTerminalProcessAwakeTitle(),
    id: TERMINAL_PROCESS_AWAKE_SEARCH_ENTRY_ID,
    description: getTerminalProcessAwakeDescription(),
    keywords: getTerminalProcessAwakeSearchKeywords()
  }
}
