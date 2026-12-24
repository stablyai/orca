import type { SettingsSearchEntry } from '../search/settings-search'
import { translate } from '@/i18n/i18n'
import { translateSearchKeyword } from '../search/settings-search-keywords'
import { createLocalizedCatalog } from '@/i18n/localized-catalog'

export const ACCOUNTS_FIREWORKS_NEXUS_SECTION_ID = 'accounts-fireworks-nexus'

export const getAccountsFireworksNexusSearchEntries = createLocalizedCatalog(() => [
  {
    targetSectionId: ACCOUNTS_FIREWORKS_NEXUS_SECTION_ID,
    title: translate(
      'auto.components.settings.accounts.search.fireworksNexus.title',
      'Fireworks Nexus'
    ),
    description: translate(
      'auto.components.settings.accounts.search.fireworksNexus.description',
      'Track Fireworks Nexus sign-in, routed harnesses, and plan usage in the status bar.'
    ),
    keywords: [
      ...translateSearchKeyword(
        'auto.components.settings.accounts.search.fireworksNexus.kw.fireworks',
        'fireworks'
      ),
      ...translateSearchKeyword(
        'auto.components.settings.accounts.search.fireworksNexus.kw.nexus',
        'nexus'
      ),
      ...translateSearchKeyword(
        'auto.components.settings.accounts.search.fireworksNexus.kw.harness',
        'harness'
      ),
      ...translateSearchKeyword(
        'auto.components.settings.accounts.search.fireworksNexus.kw.claude',
        'claude'
      ),
      ...translateSearchKeyword(
        'auto.components.settings.accounts.search.fireworksNexus.kw.codex',
        'codex'
      ),
      ...translateSearchKeyword('auto.components.settings.accounts.search.3a9b6d2c4e', 'api key'),
      ...translateSearchKeyword(
        'auto.components.settings.accounts.search.86edc96bc9',
        'status bar'
      ),
      ...translateSearchKeyword(
        'auto.components.settings.accounts.search.cursor.kw.usage',
        'usage'
      ),
      ...translateSearchKeyword(
        'auto.components.settings.accounts.search.fireworksNexus.kw.session',
        'session'
      ),
      ...translateSearchKeyword(
        'auto.components.settings.accounts.search.fireworksNexus.kw.monthly',
        'monthly'
      ),
      // The usage row has no global result of its own; its copy finds this provider entry.
      ...translateSearchKeyword(
        'auto.components.settings.FireworksNexusAccountsSection.usageDescription',
        'Session and monthly Fireworks Nexus plan usage for the signed-in account.'
      ),
      ...translateSearchKeyword(
        'auto.components.settings.FireworksNexusAccountsSection.usageTitle',
        'Plan usage'
      )
    ]
  }
])

export const FIREWORKS_NEXUS_ROW_SEARCH_KEYWORDS = [
  'fireworks',
  'nexus',
  'plan',
  'usage',
  'credits',
  'status bar'
]

/** Plan-usage row filter; never add it to getAccountsPaneSearchEntries (duplicate global result). */
export const getAccountsFireworksNexusUsageRowSearchEntry = createLocalizedCatalog(
  (): SettingsSearchEntry => ({
    title: translate(
      'auto.components.settings.FireworksNexusAccountsSection.usageTitle',
      'Plan usage'
    ),
    description: translate(
      'auto.components.settings.FireworksNexusAccountsSection.usageDescription',
      'Session and monthly Fireworks Nexus plan usage for the signed-in account.'
    ),
    keywords: FIREWORKS_NEXUS_ROW_SEARCH_KEYWORDS
  })
)
