import { getAccountsMistralVibeSearchEntries } from './providers/mistral-vibe-accounts-search'
import type { SettingsSearchEntry } from '../search/settings-search'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import { searchKeywords } from '../search/settings-search-keywords'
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

export const getAccountsLocationSearchEntries = createLocalizedCatalog(() => [
  {
    title: translate('auto.components.settings.accounts.search.5e2101f61f', 'Account location'),
    description: translate(
      'auto.components.settings.accounts.search.b84a5b0c8a',
      'View and add accounts on this device or in WSL.'
    ),
    keywords: searchKeywords([
      ['auto.components.settings.accounts.search.06662af91e', 'account'],
      ['auto.components.settings.accounts.search.593720c17f', 'location'],
      ['auto.components.settings.accounts.search.bdbd1e668e', 'windows'],
      ['auto.components.settings.accounts.search.0b4d948eb5', 'wsl'],
      ['auto.components.settings.accounts.search.488a7e9206', 'linux'],
      ['auto.components.settings.accounts.search.9f70aa706c', 'provider'],
      ['auto.components.settings.accounts.search.e02c136ad0', 'auth']
    ])
  }
])

const getAutomaticSwitchingSearchEntries = createLocalizedCatalog(() => [
  {
    title: translate('accounts.automaticSwitch.title', 'Switch accounts automatically'),
    keywords: automaticSwitchSearchKeywords(),
    targetSectionId: 'accounts-automatic-switch'
  }
])

export const getAccountsCodexSearchEntries = createLocalizedCatalog(() => [
  {
    title: translate('auto.components.settings.accounts.search.54c541fc6e', 'Codex accounts'),
    description: translate(
      'auto.components.settings.accounts.search.b40d5b6570',
      'Switch Codex accounts and check live rate limits.'
    ),
    keywords: searchKeywords([
      ['auto.components.settings.accounts.search.70d1b8def5', 'codex'],
      ['auto.components.settings.accounts.search.06662af91e', 'account'],
      ['auto.components.settings.accounts.search.e949b08ffb', 'rate limit'],
      ['auto.components.settings.accounts.search.86edc96bc9', 'status bar'],
      ['auto.components.settings.accounts.search.c759741d77', 'quota'],
      ['auto.components.settings.accounts.search.f2d666a886', 'optional'],
      ['auto.components.settings.accounts.search.77e32a2ad3', 'reauthenticate'],
      ['auto.components.settings.accounts.search.02c438bc7b', 'expired'],
      ['auto.components.settings.accounts.search.042885c07c', 'out of date']
    ])
  },
  {
    targetSectionId: ACCOUNTS_SECTION_IDS.codex,
    title: translate('auto.components.settings.accounts.search.4518496456', 'Active Codex account'),
    description: translate(
      'auto.components.settings.accounts.search.87a4a8584e',
      'Select the account to check for remaining quota.'
    ),
    keywords: searchKeywords([
      ['auto.components.settings.accounts.search.70d1b8def5', 'codex'],
      ['auto.components.settings.accounts.search.06662af91e', 'account'],
      ['auto.components.settings.accounts.search.5b3f18ef4a', 'switch'],
      ['auto.components.settings.accounts.search.8b06729e0f', 'active'],
      ['auto.components.settings.accounts.search.86edc96bc9', 'status bar'],
      ['auto.components.settings.accounts.search.f2d666a886', 'optional'],
      ['auto.components.settings.accounts.search.35b461d817', 'sign in']
    ])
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
    keywords: searchKeywords([
      ['auto.components.settings.accounts.search.8dcbef1856', 'opencode'],
      ['auto.components.settings.accounts.search.61f7d1fcbe', 'cookie'],
      ['auto.components.settings.accounts.search.9c4e40cf6b', 'session'],
      ['auto.components.settings.accounts.search.37020a02c2', 'console'],
      ['auto.components.settings.accounts.search.e949b08ffb', 'rate limit'],
      ['auto.components.settings.accounts.search.86edc96bc9', 'status bar']
    ])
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
    keywords: searchKeywords([
      ['auto.components.settings.accounts.search.8dcbef1856', 'opencode'],
      ['auto.components.settings.accounts.search.be8b621bdc', 'workspace'],
      ['auto.components.settings.accounts.search.421c6be25e', 'id'],
      ['auto.components.settings.accounts.search.7e67d7d1b6', 'wrk'],
      ['auto.components.settings.accounts.search.e949b08ffb', 'rate limit'],
      ['auto.components.settings.accounts.search.86edc96bc9', 'status bar']
    ])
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
    keywords: searchKeywords([
      ['auto.components.settings.accounts.search.8dcbef1856', 'opencode', { aliases: ['go'] }],
      [
        'auto.components.settings.accounts.search.3a9b6d2c4e',
        'api key',
        { aliases: ['api', 'key'] }
      ],
      ['auto.components.settings.integrations.search.3c3d3d8ffa', 'connect'],
      ['auto.components.settings.accounts.search.e949b08ffb', 'rate limit'],
      ['auto.components.settings.accounts.search.86edc96bc9', 'status bar']
    ])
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
    keywords: searchKeywords([
      ['auto.components.settings.accounts.search.d2c6a0e8f1', 'grok'],
      ['auto.components.settings.accounts.search.c1b5f9d7e0', 'xai'],
      ['auto.components.settings.accounts.search.cursor.kw.usage', 'usage'],
      ['auto.components.stats.stats.search.d6e9f0a1b2', 'credits'],
      ['auto.components.settings.accounts.search.b0a4e8c6d9', 'oauth'],
      ['auto.components.settings.accounts.search.a9f3d7b5c8', 'login'],
      ['auto.components.settings.accounts.search.e949b08ffb', 'rate limit'],
      ['auto.components.settings.accounts.search.86edc96bc9', 'status bar']
    ])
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
    keywords: searchKeywords([
      ['accounts.antigravity.keyword.antigravity', 'antigravity'],
      ['accounts.antigravity.keyword.agy', 'agy'],
      ['accounts.antigravity.keyword.google', 'google'],
      ['accounts.antigravity.keyword.accounts', 'accounts'],
      ['auto.components.settings.accounts.search.a9f3d7b5c8', 'login'],
      ['accounts.antigravity.chatTitle', 'Antigravity Chat'],
      ['accounts.antigravity.terminalTitle', 'agy in the terminal']
    ])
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
    keywords: searchKeywords([
      ['auto.components.settings.accounts.search.cursor.kw.cursor', 'cursor'],
      ['auto.components.settings.accounts.search.cursor.kw.usage', 'usage'],
      ['auto.components.settings.accounts.search.cursor.kw.spend', 'spend'],
      ['auto.components.settings.accounts.search.cursor.kw.rateLimit', 'rate limit'],
      ['auto.components.settings.accounts.search.cursor.kw.statusBar', 'status bar']
    ])
  }
])

/** Shared with the rendered group, so whatever finds the entry also shows its rows. */
export function automaticSwitchSearchKeywords(t?: Translate): string[] {
  return searchKeywords(
    [
      ['auto.components.settings.accounts.search.06662af91e', 'account'],
      ['auto.components.settings.accounts.search.5b3f18ef4a', 'switch'],
      ['accounts.earlyUsage', '5-hour weekly usage threshold'],
      ['accounts.automaticSwitch.fiveHour', 'Switch at 5-hour usage'],
      ['accounts.automaticSwitch.weekly', 'Switch at weekly usage']
    ],
    t
  )
}

function buildAccountsPaneSearchEntries(includeZcodeCliSetup: boolean): SettingsSearchEntry[] {
  return [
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
  includeAutomaticSwitching?: boolean
}): SettingsSearchEntry[] {
  return [
    ...(options?.includeAutomaticSwitching ? getAutomaticSwitchingSearchEntries() : []),
    ...(options?.includeZcodeCliSetup
      ? getAccountsPaneSearchEntriesWithZcodeCli()
      : getAccountsPaneSearchEntriesWithoutZcodeCli())
  ]
}
