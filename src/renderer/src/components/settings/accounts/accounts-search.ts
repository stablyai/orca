import { getAccountsMistralVibeSearchEntries } from './providers/mistral-vibe-accounts-search'
import type { SettingsSearchEntry } from '../search/settings-search'
import { translate } from '@/i18n/i18n'
import { translateSearchKeyword } from '../search/settings-search-keywords'
import { createLocalizedCatalog } from '@/i18n/localized-catalog'
import { getAccountsClaudeSearchEntries } from './accounts-claude-search'
import { getAccountsGeminiSearchEntries } from './accounts-gemini-search'
import {
  ACCOUNTS_COPILOT_SECTION_ID,
  getAccountsCopilotSearchEntries
} from './accounts-copilot-search'
import {
  ACCOUNTS_DEEPSEEK_SECTION_ID,
  getAccountsDeepSeekSearchEntries
} from './accounts-deepseek-search'
import {
  ACCOUNTS_MINIMAX_SECTION_ID,
  getAccountsMiniMaxSearchEntries
} from './accounts-minimax-search'
import { getRunningSessionSwitchSearchEntries } from './running-session-switch-search'
import {
  ACCOUNTS_ZCODE_SECTION_ID,
  getAccountsZcodePlanSearchEntries
} from './accounts-zcode-plan-search'

export {
  getAccountsDeepSeekSearchEntries,
  getAccountsMiniMaxSearchEntries,
  getAccountsZcodePlanSearchEntries
}

export const ACCOUNTS_SECTION_IDS = {
  codex: 'accounts-codex',
  zcode: ACCOUNTS_ZCODE_SECTION_ID,
  minimax: ACCOUNTS_MINIMAX_SECTION_ID,
  grok: 'accounts-grok',
  antigravity: 'accounts-antigravity',
  cursor: 'accounts-cursor',
  copilot: ACCOUNTS_COPILOT_SECTION_ID,
  deepseek: ACCOUNTS_DEEPSEEK_SECTION_ID
} as const

export const getAutomaticSwitchSearchEntry = createLocalizedCatalog(() => ({
  title: translate('accounts.automaticSwitch.title', 'Switch accounts automatically'),
  keywords: [
    translate('accounts.automaticSwitch.strategy', 'Switching order'),
    translate('accounts.automaticSwitch.rotation', 'Rotate in order'),
    translate('accounts.automaticSwitch.fixed', 'Fixed priority')
  ]
}))

export const getAccountsLocationSearchEntries = createLocalizedCatalog(() => [
  {
    title: translate('auto.components.settings.accounts.search.5e2101f61f', 'Account location'),
    description: translate(
      'auto.components.settings.accounts.search.b84a5b0c8a',
      'View and add accounts on this device or in WSL.'
    ),
    keywords: [
      ...translateSearchKeyword('auto.components.settings.accounts.search.06662af91e', 'account'),
      ...translateSearchKeyword('auto.components.settings.accounts.search.593720c17f', 'location'),
      ...translateSearchKeyword('auto.components.settings.accounts.search.bdbd1e668e', 'windows'),
      ...translateSearchKeyword('auto.components.settings.accounts.search.0b4d948eb5', 'wsl'),
      ...translateSearchKeyword('auto.components.settings.accounts.search.488a7e9206', 'linux'),
      ...translateSearchKeyword('auto.components.settings.accounts.search.9f70aa706c', 'provider'),
      ...translateSearchKeyword('auto.components.settings.accounts.search.e02c136ad0', 'auth')
    ]
  }
])

export const getAccountsCodexSearchEntries = createLocalizedCatalog(() => [
  {
    title: translate('auto.components.settings.accounts.search.54c541fc6e', 'Codex accounts'),
    description: translate(
      'auto.components.settings.accounts.search.b40d5b6570',
      'Switch Codex accounts and check live rate limits.'
    ),
    keywords: [
      ...translateSearchKeyword('auto.components.settings.accounts.search.70d1b8def5', 'codex'),
      ...translateSearchKeyword('auto.components.settings.accounts.search.06662af91e', 'account'),
      ...translateSearchKeyword(
        'auto.components.settings.accounts.search.e949b08ffb',
        'rate limit'
      ),
      ...translateSearchKeyword(
        'auto.components.settings.accounts.search.86edc96bc9',
        'status bar'
      ),
      ...translateSearchKeyword('auto.components.settings.accounts.search.c759741d77', 'quota'),
      ...translateSearchKeyword('auto.components.settings.accounts.search.f2d666a886', 'optional'),
      ...translateSearchKeyword(
        'auto.components.settings.accounts.search.77e32a2ad3',
        'reauthenticate'
      ),
      ...translateSearchKeyword('auto.components.settings.accounts.search.02c438bc7b', 'expired'),
      ...translateSearchKeyword(
        'auto.components.settings.accounts.search.042885c07c',
        'out of date'
      )
    ]
  },
  {
    targetSectionId: ACCOUNTS_SECTION_IDS.codex,
    title: translate('auto.components.settings.accounts.search.4518496456', 'Active Codex account'),
    description: translate(
      'auto.components.settings.accounts.search.87a4a8584e',
      'Select the account to check for remaining quota.'
    ),
    keywords: [
      ...translateSearchKeyword('auto.components.settings.accounts.search.70d1b8def5', 'codex'),
      ...translateSearchKeyword('auto.components.settings.accounts.search.06662af91e', 'account'),
      ...translateSearchKeyword('auto.components.settings.accounts.search.5b3f18ef4a', 'switch'),
      ...translateSearchKeyword('auto.components.settings.accounts.search.8b06729e0f', 'active'),
      ...translateSearchKeyword(
        'auto.components.settings.accounts.search.86edc96bc9',
        'status bar'
      ),
      ...translateSearchKeyword('auto.components.settings.accounts.search.f2d666a886', 'optional'),
      ...translateSearchKeyword('auto.components.settings.accounts.search.35b461d817', 'sign in')
    ]
  }
])

export const getAccountsOpencodeSearchEntries = createLocalizedCatalog(() => [
  {
    title: translate(
      'auto.components.settings.accounts.search.f0e6678f99',
      'OpenCode Go session cookie'
    ),
    description: translate(
      'auto.components.settings.accounts.search.25591bf95b',
      'Paste the full opencode.ai Cookie header, including __Host-console_session, for rate limit fetching.'
    ),
    keywords: [
      ...translateSearchKeyword('auto.components.settings.accounts.search.8dcbef1856', 'opencode'),
      ...translateSearchKeyword('auto.components.settings.accounts.search.61f7d1fcbe', 'cookie'),
      ...translateSearchKeyword('auto.components.settings.accounts.search.9c4e40cf6b', 'session'),
      ...translateSearchKeyword('auto.components.settings.accounts.search.37020a02c2', 'console'),
      ...translateSearchKeyword(
        'auto.components.settings.accounts.search.e949b08ffb',
        'rate limit'
      ),
      ...translateSearchKeyword('auto.components.settings.accounts.search.86edc96bc9', 'status bar')
    ]
  },
  {
    title: translate(
      'auto.components.settings.accounts.search.8eef999193',
      'OpenCode Go workspace ID'
    ),
    description: translate(
      'auto.components.settings.accounts.search.38d22ff8d6',
      'Optional workspace ID override if the automatic lookup fails.'
    ),
    keywords: [
      ...translateSearchKeyword('auto.components.settings.accounts.search.8dcbef1856', 'opencode'),
      ...translateSearchKeyword('auto.components.settings.accounts.search.be8b621bdc', 'workspace'),
      ...translateSearchKeyword('auto.components.settings.accounts.search.421c6be25e', 'id'),
      ...translateSearchKeyword('auto.components.settings.accounts.search.7e67d7d1b6', 'wrk'),
      ...translateSearchKeyword(
        'auto.components.settings.accounts.search.e949b08ffb',
        'rate limit'
      ),
      ...translateSearchKeyword('auto.components.settings.accounts.search.86edc96bc9', 'status bar')
    ]
  },
  {
    title: translate(
      'auto.components.settings.AccountsPane.opencodeGo.apiKey.9447604f08',
      'OpenCode Go API key'
    ),
    description: translate(
      'auto.components.settings.AccountsPane.opencodeGo.apiKey.description',
      'Optional override. Orca checks the key saved by /connect first, then OPENCODE_API_KEY.'
    ),
    keywords: [
      ...translateSearchKeyword('auto.components.settings.accounts.search.8dcbef1856', 'opencode', {
        aliases: ['go']
      }),
      ...translateSearchKeyword('auto.components.settings.accounts.search.3a9b6d2c4e', 'api key', {
        aliases: ['api', 'key']
      }),
      ...translateSearchKeyword(
        'auto.components.settings.integrations.search.3c3d3d8ffa',
        'connect'
      ),
      ...translateSearchKeyword(
        'auto.components.settings.accounts.search.e949b08ffb',
        'rate limit'
      ),
      ...translateSearchKeyword('auto.components.settings.accounts.search.86edc96bc9', 'status bar')
    ]
  }
])

export const getAccountsGrokSearchEntries = createLocalizedCatalog(() => [
  {
    targetSectionId: ACCOUNTS_SECTION_IDS.grok,
    title: translate('auto.components.settings.accounts.search.f4a8c2e1b7', 'Grok (xAI) usage'),
    description: translate(
      'auto.components.settings.accounts.search.e3b7d1f9a2',
      'OAuth sign-in via Grok CLI (grok login) for weekly credit usage.'
    ),
    keywords: [
      ...translateSearchKeyword('auto.components.settings.accounts.search.d2c6a0e8f1', 'grok'),
      ...translateSearchKeyword('auto.components.settings.accounts.search.c1b5f9d7e0', 'xai'),
      ...translateSearchKeyword(
        'auto.components.settings.accounts.search.cursor.kw.usage',
        'usage'
      ),
      ...translateSearchKeyword('auto.components.stats.stats.search.d6e9f0a1b2', 'credits'),
      ...translateSearchKeyword('auto.components.settings.accounts.search.b0a4e8c6d9', 'oauth'),
      ...translateSearchKeyword('auto.components.settings.accounts.search.a9f3d7b5c8', 'login'),
      ...translateSearchKeyword(
        'auto.components.settings.accounts.search.e949b08ffb',
        'rate limit'
      ),
      ...translateSearchKeyword('auto.components.settings.accounts.search.86edc96bc9', 'status bar')
    ]
  }
])

export const getAccountsAntigravitySearchEntries = createLocalizedCatalog(() => [
  {
    targetSectionId: ACCOUNTS_SECTION_IDS.antigravity,
    title: translate('accounts.antigravity.fd47b5a5dd', 'Antigravity accounts'),
    description: translate(
      'accounts.antigravity.searchDescription',
      'Save and select native agy Google accounts on the execution host.'
    ),
    keywords: [
      ...translateSearchKeyword('accounts.antigravity.keyword.antigravity', 'antigravity'),
      ...translateSearchKeyword('accounts.antigravity.keyword.agy', 'agy'),
      ...translateSearchKeyword('accounts.antigravity.keyword.google', 'google'),
      ...translateSearchKeyword('accounts.antigravity.keyword.accounts', 'accounts'),
      ...translateSearchKeyword('auto.components.settings.accounts.search.a9f3d7b5c8', 'login'),
      ...translateSearchKeyword('accounts.antigravity.chatTitle', 'Antigravity Chat'),
      ...translateSearchKeyword('accounts.antigravity.terminalTitle', 'agy in the terminal')
    ]
  },
  {
    targetSectionId: 'accounts-antigravity-terminals',
    ...getRunningSessionSwitchSearchEntries().antigravity
  }
])

export const getAccountsCursorSearchEntries = createLocalizedCatalog(() => [
  {
    targetSectionId: ACCOUNTS_SECTION_IDS.cursor,
    title: translate('auto.components.settings.accounts.search.cursor.39bbdebe13', 'Cursor usage'),
    description: translate(
      'auto.components.settings.accounts.search.cursor.description',
      'Check plan usage with your local Cursor login (cursor-agent login).'
    ),
    keywords: [
      ...translateSearchKeyword(
        'auto.components.settings.accounts.search.cursor.kw.cursor',
        'cursor'
      ),
      ...translateSearchKeyword(
        'auto.components.settings.accounts.search.cursor.kw.usage',
        'usage'
      ),
      ...translateSearchKeyword(
        'auto.components.settings.accounts.search.cursor.kw.spend',
        'spend'
      ),
      ...translateSearchKeyword(
        'auto.components.settings.accounts.search.cursor.kw.rateLimit',
        'rate limit'
      ),
      ...translateSearchKeyword(
        'auto.components.settings.accounts.search.cursor.kw.statusBar',
        'status bar'
      )
    ]
  }
])

function buildAccountsPaneSearchEntries(includeZcodeCliSetup: boolean): SettingsSearchEntry[] {
  return [
    getAutomaticSwitchSearchEntry(),
    ...getAccountsLocationSearchEntries(),
    ...getAccountsClaudeSearchEntries(),
    ...getAccountsCodexSearchEntries(),
    ...getAccountsOpencodeSearchEntries(),
    ...getAccountsMiniMaxSearchEntries(),
    ...getAccountsGrokSearchEntries(),
    ...getAccountsAntigravitySearchEntries(),
    ...getAccountsGeminiSearchEntries(),
    ...getAccountsCursorSearchEntries(),
    ...getAccountsCopilotSearchEntries(),
    ...getAccountsMistralVibeSearchEntries(),
    ...getAccountsZcodePlanSearchEntries({ includeCliSetup: includeZcodeCliSetup }),
    ...getAccountsDeepSeekSearchEntries()
  ]
}

const getAccountsPaneSearchEntriesWithoutZcodeCli = createLocalizedCatalog(() =>
  buildAccountsPaneSearchEntries(false)
)

const getAccountsPaneSearchEntriesWithZcodeCli = createLocalizedCatalog(() =>
  buildAccountsPaneSearchEntries(true)
)

export function getAccountsPaneSearchEntries(options?: {
  includeZcodeCliSetup?: boolean
}): SettingsSearchEntry[] {
  return options?.includeZcodeCliSetup
    ? getAccountsPaneSearchEntriesWithZcodeCli()
    : getAccountsPaneSearchEntriesWithoutZcodeCli()
}
