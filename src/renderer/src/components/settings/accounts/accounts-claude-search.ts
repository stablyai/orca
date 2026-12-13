import type { SettingsSearchEntry } from '../search/settings-search'
import { translate } from '@/i18n/i18n'
import { translateSearchKeyword } from '../search/settings-search-keywords'
import { getRunningSessionSwitchSearchEntries } from './running-session-switch-search'
import { createLocalizedCatalog } from '@/i18n/localized-catalog'

const getAskClaudeAccountPerProjectSearchEntry = createLocalizedCatalog(
  (): SettingsSearchEntry => ({
    title: translate(
      'auto.components.settings.AccountsPane.askClaudeAccountPerProjectTitle',
      'Ask which Claude account to use for each project'
    ),
    description: translate(
      'auto.components.settings.AccountsPane.askClaudeAccountPerProjectDescription',
      'When on, projects without a saved Claude account ask before starting Claude.'
    ),
    keywords: [
      ...translateSearchKeyword('auto.components.settings.accounts.search.e14049e1a8', 'claude'),
      ...translateSearchKeyword('auto.components.settings.accounts.search.06662af91e', 'account'),
      ...translateSearchKeyword(
        'auto.components.settings.accounts.search.askPerProjectAccounts',
        'accounts'
      ),
      ...translateSearchKeyword(
        'auto.components.settings.accounts.search.askPerProjectProject',
        'project'
      ),
      ...translateSearchKeyword(
        'auto.components.settings.accounts.search.askPerProjectPerProject',
        'per project'
      ),
      ...translateSearchKeyword('auto.components.settings.accounts.search.askPerProjectAsk', 'ask'),
      ...translateSearchKeyword(
        'auto.components.settings.accounts.search.askPerProjectAskWhich',
        'ask which'
      ),
      ...translateSearchKeyword(
        'auto.components.settings.accounts.search.askPerProjectPrompt',
        'prompt'
      )
    ]
  })
)

// Why: the toggle's own SearchableSetting needs the identical keyword set so a
// query that opens this pane section also keeps the toggle itself visible.
export function getAskClaudeAccountPerProjectSearchKeywords(): string[] {
  return getAskClaudeAccountPerProjectSearchEntry().keywords ?? []
}

export const getAccountsClaudeSearchEntries = createLocalizedCatalog(() => [
  {
    title: translate('auto.components.settings.accounts.search.be3a748ebb', 'Claude accounts'),
    description: translate(
      'auto.components.settings.accounts.search.dd75a73991',
      'Optional account switching for Claude while preserving shared chat context.'
    ),
    keywords: [
      ...translateSearchKeyword('auto.components.settings.accounts.search.e14049e1a8', 'claude'),
      ...translateSearchKeyword('auto.components.settings.accounts.search.06662af91e', 'account'),
      ...translateSearchKeyword('auto.components.settings.accounts.search.5b3f18ef4a', 'switch'),
      ...translateSearchKeyword('auto.components.settings.accounts.search.8b06729e0f', 'active'),
      ...translateSearchKeyword(
        'auto.components.settings.accounts.search.e949b08ffb',
        'rate limit'
      ),
      ...translateSearchKeyword(
        'auto.components.settings.accounts.search.86edc96bc9',
        'status bar'
      ),
      ...translateSearchKeyword('auto.components.settings.accounts.search.c759741d77', 'quota'),
      ...translateSearchKeyword('auto.components.settings.accounts.search.f2d666a886', 'optional')
    ]
  },
  { ...getAskClaudeAccountPerProjectSearchEntry(), targetSectionId: 'accounts-claude-terminals' },
  {
    ...getRunningSessionSwitchSearchEntries().claude,
    targetSectionId: 'accounts-claude-terminals'
  },
  {
    targetSectionId: 'accounts-claude-polling',
    title: translate('accounts.claude.oauthUsage.title', 'Claude usage polling'),
    description: translate(
      'accounts.claude.oauthUsage.description',
      'Uses your Claude Code sign-in to check usage, credits, and inactive accounts. Turn off to use live terminal readings only.'
    ),
    keywords: [
      ...translateSearchKeyword('auto.components.settings.accounts.search.e14049e1a8', 'claude'),
      ...translateSearchKeyword(
        'auto.components.settings.accounts.search.cursor.kw.usage',
        'usage'
      ),
      ...translateSearchKeyword('auto.components.settings.accounts.search.933deaf732', 'oauth'),
      ...translateSearchKeyword(
        'auto.components.settings.accounts.search.7118d2f908',
        'credentials'
      ),
      ...translateSearchKeyword(
        'auto.components.settings.accounts.search.e949b08ffb',
        'rate limit'
      ),
      ...translateSearchKeyword('auto.components.settings.accounts.search.86edc96bc9', 'status bar')
    ]
  }
])
