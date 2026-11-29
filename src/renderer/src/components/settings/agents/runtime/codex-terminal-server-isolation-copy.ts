import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import { searchKeywords } from '../../search/settings-search-keywords'

export function getCodexTerminalServerIsolationTitle(t: Translate = translate): string {
  return t(
    'settings.agents.codexTerminalServerIsolation.title',
    'Run each Codex terminal on its own server'
  )
}

export function getCodexTerminalServerIsolationDescription(t: Translate = translate): string {
  return t(
    'settings.agents.codexTerminalServerIsolation.description',
    "Keeps Kairo's status and closing tabs working correctly. Turn off to use Codex's shared server and its agents overview. Applies to new terminals."
  )
}

export function getCodexSharedServerWarningTitle(t: Translate = translate): string {
  return t(
    'settings.agents.codexSharedServerWarning.title',
    'Warn when a Codex tab shares a server'
  )
}

export function getCodexSharedServerWarningDescription(t: Translate = translate): string {
  return t(
    'settings.agents.codexSharedServerWarning.description',
    'Shows a notice on a Codex you started yourself when it shares a server with other tabs, because its agent status may be wrong.'
  )
}

export function getCodexTerminalServerIsolationSearchKeywords(t?: Translate): string[] {
  return searchKeywords(
    [
      {
        key: 'auto.components.settings.agents.search.5ded38b843',
        fallback: 'codex',
        englishOnly: true
      },
      { key: 'auto.components.settings.agents.search.7e15b89f6e', fallback: 'server' },
      { key: 'auto.components.settings.agents.search.ff457e1e7b', fallback: 'daemon' },
      { key: 'auto.components.settings.agents.search.9f3becc4e8', fallback: 'shared' },
      { key: 'auto.components.settings.agents.search.34337ed5c7', fallback: 'isolate' },
      { key: 'auto.components.settings.agents.search.9a84e65118', fallback: 'agents overview' },
      { key: 'auto.components.settings.agents.search.6984d4291a', fallback: 'status' }
    ],
    t
  )
}
