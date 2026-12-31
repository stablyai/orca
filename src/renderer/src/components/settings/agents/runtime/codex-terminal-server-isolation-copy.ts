import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import { searchKeywords } from '../../search/settings-search-keywords'

export function getCodexTerminalServerIsolationTitle(t: Translate = translate): string {
  return t(
    'settings.agents.codexTerminalServerIsolation.title',
    'Separate server per Codex terminal'
  )
}

export function getCodexTerminalServerIsolationDescription(t: Translate = translate): string {
  return t(
    'settings.agents.codexTerminalServerIsolation.description',
    'New terminals track status and close independently. Turn off for Codex’s agents overview.'
  )
}

export function getCodexSharedServerWarningTitle(t: Translate = translate): string {
  return t('settings.agents.codexSharedServerWarning.title', 'Warn about shared Codex servers')
}

export function getCodexSharedServerWarningDescription(t: Translate = translate): string {
  return t(
    'settings.agents.codexSharedServerWarning.description',
    'Manually started Codex sessions may show the wrong status on a shared server.'
  )
}

export function getCodexTerminalServerIsolationSearchKeywords(t?: Translate): string[] {
  return searchKeywords(
    [
      ['auto.components.settings.agents.search.5ded38b843', 'codex', { englishOnly: true }],
      ['auto.components.settings.agents.search.7e15b89f6e', 'server'],
      ['auto.components.settings.agents.search.ff457e1e7b', 'daemon'],
      ['auto.components.settings.agents.search.9f3becc4e8', 'shared'],
      ['auto.components.settings.agents.search.34337ed5c7', 'isolate'],
      ['auto.components.settings.agents.search.9a84e65118', 'agents overview'],
      ['auto.components.settings.agents.search.6984d4291a', 'status'],
      ['settings.agents.codexSharedServerWarning.title', 'Warn about shared Codex servers']
    ],
    t
  )
}
