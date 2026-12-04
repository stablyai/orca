import type { SettingsSearchEntry } from '../search/settings-search'
import { translate } from '@/i18n/i18n'
import { translateSearchKeyword } from '../search/settings-search-keywords'
import { createLocalizedCatalog } from '@/i18n/localized-catalog'
import { getAccountsClaudeSearchEntries } from './accounts-claude-search'
import {
  ACCOUNTS_COPILOT_SECTION_ID,
  getAccountsCopilotSearchEntries
} from './accounts-copilot-search'

export const ACCOUNTS_SECTION_IDS = {
  codex: 'accounts-codex',
  gemini: 'accounts-gemini',
  minimax: 'accounts-minimax',
  grok: 'accounts-grok',
  antigravity: 'accounts-antigravity',
  cursor: 'accounts-cursor',
  copilot: ACCOUNTS_COPILOT_SECTION_ID,
  deepseek: 'accounts-deepseek'
} as const

export const getAccountsLocationSearchEntries = createLocalizedCatalog(() => [
  {
    title: translate('auto.components.settings.accounts.search.5e2101f61f', 'Account location'),
    description: translate(
      'auto.components.settings.accounts.search.b84a5b0c8a',
      'Choose whether provider accounts are inspected and added on this device or in WSL.'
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
      'Optional account switching for Codex and live rate limit fetching.'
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
      'Choose which optional saved Codex account powers live quota reads.'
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
      'OpenCode Go workspace id'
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
  }
])

export const getAccountsMiniMaxSearchEntries = createLocalizedCatalog(() => [
  {
    targetSectionId: ACCOUNTS_SECTION_IDS.minimax,
    title: translate('auto.components.settings.accounts.search.9b6ce52c36', 'MiniMax usage'),
    description: translate(
      'auto.components.settings.accounts.search.f8374c3151',
      'Configure MiniMax usage tracking. Pick the overseas or China endpoint, then paste a session cookie or save an API key that works on either host.'
    ),
    keywords: [
      ...translateSearchKeyword('auto.components.settings.accounts.search.d16378a88f', 'minimax'),
      ...translateSearchKeyword('auto.components.settings.accounts.search.61f7d1fcbe', 'cookie'),
      ...translateSearchKeyword('auto.components.settings.accounts.search.9c4e40cf6b', 'session'),
      ...translateSearchKeyword('auto.components.settings.accounts.search.b2c4e7f1a8', 'endpoint'),
      ...translateSearchKeyword('auto.components.settings.accounts.search.3a9b6d2c4e', 'api key'),
      ...translateSearchKeyword('auto.components.settings.accounts.search.5d8f1a3b7c', 'china'),
      ...translateSearchKeyword('auto.components.settings.accounts.search.7e2a4b8c1d', 'overseas'),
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
    title: translate('auto.components.settings.accounts.search.f4a8c2e1b7', 'Grok (xAI) Usage'),
    description: translate(
      'auto.components.settings.accounts.search.e3b7d1f9a2',
      'OAuth sign-in via Grok CLI (grok login) for weekly credit usage.'
    ),
    keywords: [
      ...translateSearchKeyword('auto.components.settings.accounts.search.d2c6a0e8f1', 'grok'),
      ...translateSearchKeyword('auto.components.settings.accounts.search.c1b5f9d7e0', 'xai'),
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
  }
])

export const getAccountsCursorSearchEntries = createLocalizedCatalog(() => [
  {
    targetSectionId: ACCOUNTS_SECTION_IDS.cursor,
    title: translate('auto.components.settings.accounts.search.cursor.39bbdebe13', 'Cursor usage'),
    description: translate(
      'auto.components.settings.accounts.search.cursor.description',
      'Plan usage read from the Cursor sign-in already on this computer (cursor-agent login).'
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

export const getAccountsZcodePlanSearchEntries = createLocalizedCatalog(() => [
  {
    title: translate(
      'auto.components.settings.accounts.search.zcodePlan.0db9d0465f',
      'GLM coding plan'
    ),
    description: translate(
      'auto.components.settings.accounts.search.zcodePlan.description',
      'Track Z.AI or Zhipu (BigModel) GLM Coding Plan usage. Pick the site and save the plan API key.'
    ),
    keywords: [
      ...translateSearchKeyword('auto.components.settings.accounts.search.zcodePlan.kw.glm', 'glm'),
      ...translateSearchKeyword('auto.components.settings.accounts.search.zcodePlan.kw.zai', 'zai'),
      ...translateSearchKeyword(
        'auto.components.settings.accounts.search.zcodePlan.kw.zhipu',
        'zhipu'
      ),
      ...translateSearchKeyword(
        'auto.components.settings.accounts.search.zcodePlan.kw.bigmodel',
        'bigmodel'
      ),
      ...translateSearchKeyword(
        'auto.components.settings.accounts.search.zcodePlan.kw.codingPlan',
        'coding plan'
      ),
      ...translateSearchKeyword(
        'auto.components.settings.accounts.search.zcodePlan.kw.rateLimit',
        'rate limit'
      )
    ]
  }
])

export const getAccountsGeminiSearchEntries = createLocalizedCatalog(() => [
  {
    targetSectionId: ACCOUNTS_SECTION_IDS.gemini,
    title: translate('auto.components.settings.AccountsPane.0c64dc2a64', 'Gemini CLI'),
    description: translate(
      'auto.components.settings.AccountsPane.d676c41fc6',
      'Extracts OAuth credentials from your local Gemini CLI installation to authenticate with Google. This uses credentials issued to the Gemini CLI app, not Orca. May break if Google updates the CLI. Use at your own risk.'
    ),
    keywords: [
      ...translateSearchKeyword('auto.components.settings.accounts.search.gemini', 'gemini'),
      ...translateSearchKeyword('auto.components.settings.accounts.search.cli', 'cli'),
      ...translateSearchKeyword('auto.components.settings.accounts.search.oauth', 'oauth'),
      ...translateSearchKeyword('auto.components.settings.accounts.search.credentials', 'credentials'),
      ...translateSearchKeyword('auto.components.settings.accounts.search.e949b08ffb', 'rate limit'),
      ...translateSearchKeyword('auto.components.settings.accounts.search.86edc96bc9', 'status bar')
    ]
  }
])

export const getAccountsDeepSeekSearchEntries = createLocalizedCatalog(() => [
  {
    targetSectionId: ACCOUNTS_SECTION_IDS.deepseek,
    title: translate('auto.components.settings.accounts.search.deepseek.title', 'DeepSeek API'),
    description: translate(
      'auto.components.settings.accounts.search.deepseek.description',
      'Track your DeepSeek API prepaid balance in the status bar and on mobile.'
    ),
    keywords: [
      ...translateSearchKeyword(
        'auto.components.settings.accounts.search.deepseek.kw.deepseek',
        'deepseek'
      ),
      ...translateSearchKeyword('auto.components.settings.accounts.search.deepseek.kw.dsh', 'dsh'),
      ...translateSearchKeyword(
        'auto.components.settings.accounts.search.deepseek.kw.balance',
        'balance'
      ),
      ...translateSearchKeyword('auto.components.settings.accounts.search.3a9b6d2c4e', 'api key'),
      ...translateSearchKeyword('auto.components.settings.accounts.search.86edc96bc9', 'status bar')
    ]
  }
])

export const getAccountsPaneSearchEntries = createLocalizedCatalog((): SettingsSearchEntry[] => [
  ...getAccountsLocationSearchEntries(),
  ...getAccountsClaudeSearchEntries(),
  ...getAccountsCodexSearchEntries(),
  ...getAccountsOpencodeSearchEntries(),
  ...getAccountsMiniMaxSearchEntries(),
  ...getAccountsGrokSearchEntries(),
  ...getAccountsAntigravitySearchEntries(),
  ...getAccountsCursorSearchEntries(),
  ...getAccountsCopilotSearchEntries(),
  ...getAccountsGeminiSearchEntries(),
  ...getAccountsZcodePlanSearchEntries(),
  ...getAccountsDeepSeekSearchEntries()
])
