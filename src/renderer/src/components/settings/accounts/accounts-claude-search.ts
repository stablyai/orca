import { translate } from '@/i18n/i18n'
import { createLocalizedCatalog } from '@/i18n/localized-catalog'
import { manualAccountMovesEnabled } from '../../../../../shared/agent-accounts/manual-account-moves'
import { searchKeywords } from '../search/settings-search-keywords'
import type { SettingsSearchEntry } from '../search/settings-search'
import type { AccountsPaneSectionModel } from './accounts-pane-types'
import { getRunningSessionSwitchSearchEntries } from './running-session-switch-search'

const CLAUDE_TERMINALS_SECTION_ID = 'accounts-claude-terminals'

export const getClaudeSearchCatalog = createLocalizedCatalog(() => [
  {
    title: translate('auto.components.settings.accounts.search.be3a748ebb', 'Claude accounts'),
    description: translate(
      'auto.components.settings.accounts.search.dd75a73991',
      'Switch Claude accounts and keep your chat history.'
    ),
    keywords: searchKeywords([
      ['auto.components.settings.accounts.search.e14049e1a8', 'claude'],
      ['auto.components.settings.accounts.search.06662af91e', 'account'],
      ['auto.components.settings.accounts.search.5b3f18ef4a', 'switch'],
      ['auto.components.settings.accounts.search.8b06729e0f', 'active'],
      ['auto.components.settings.accounts.search.e949b08ffb', 'rate limit'],
      ['auto.components.settings.accounts.search.86edc96bc9', 'status bar'],
      ['auto.components.settings.accounts.search.c759741d77', 'quota'],
      ['auto.components.settings.accounts.search.f2d666a886', 'optional']
    ])
  },
  {
    ...getRunningSessionSwitchSearchEntries().claude,
    targetSectionId: CLAUDE_TERMINALS_SECTION_ID
  },
  {
    targetSectionId: 'accounts-claude-polling',
    title: translate('accounts.claude.oauthUsage.title', 'Check Claude usage'),
    description: translate(
      'accounts.claude.oauthUsage.description',
      'Use your Claude Code login to check usage, credits and inactive accounts. Turn off for terminal readings only.'
    ),
    keywords: searchKeywords([
      ['auto.components.settings.accounts.search.e14049e1a8', 'claude'],
      ['auto.components.settings.accounts.search.cursor.kw.usage', 'usage'],
      ['auto.components.settings.accounts.search.933deaf732', 'oauth'],
      // From the former title, "Claude usage polling".
      ['auto.components.settings.accounts.search.claudePolling', 'polling'],
      ['auto.components.settings.accounts.search.7118d2f908', 'credentials'],
      ['auto.components.settings.accounts.search.e949b08ffb', 'rate limit'],
      ['auto.components.settings.accounts.search.86edc96bc9', 'status bar']
    ])
  }
])

/** Whether an account can be picked for a WSL distro here. */
export function hasUsableWslAccounts({
  isRemoteAccountScope,
  shownWslDistro,
  wslAvailable,
  wslDistros
}: Pick<AccountsPaneSectionModel, 'isRemoteAccountScope' | 'wslAvailable' | 'wslDistros'> & {
  shownWslDistro: string | null | undefined
}): boolean {
  return !isRemoteAccountScope && (!!shownWslDistro || (wslAvailable && wslDistros.length > 0))
}

/** Once Orca asks about running sessions, only an account pick for WSL still reads this setting. */
export function showsClaudeTerminalsSetting(wslAccountsUsable: boolean): boolean {
  return wslAccountsUsable || !manualAccountMovesEnabled('claude')
}

export function withShownClaudeTerminalsEntry(
  entries: SettingsSearchEntry[],
  wslAccountsUsable: boolean
): SettingsSearchEntry[] {
  return showsClaudeTerminalsSetting(wslAccountsUsable)
    ? entries
    : entries.filter((entry) => entry.targetSectionId !== CLAUDE_TERMINALS_SECTION_ID)
}

export function getAccountsClaudeSearchEntries(wslAccountsUsable: boolean): SettingsSearchEntry[] {
  return withShownClaudeTerminalsEntry(getClaudeSearchCatalog(), wslAccountsUsable)
}
