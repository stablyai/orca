import { translate } from '@/i18n/i18n'
import { createLocalizedCatalog } from '@/i18n/localized-catalog'
import { getZcodeCliSetupSearchEntry } from '../agents/launch/zcode-cli-setup-search'
import type { SettingsSearchEntry } from '../search/settings-search'
import { searchKeywords } from '../search/settings-search-keywords'

export const ACCOUNTS_ZCODE_SECTION_ID = 'accounts-zcode'

export const ZCODE_SEARCH_KEYWORDS = [
  'glm',
  'zai',
  'z.ai',
  'zhipu',
  'bigmodel',
  'coding plan',
  'start plan',
  'usage',
  'usage only',
  'quota',
  'rate limit',
  'zcode'
]

const getBaseAccountsZcodePlanSearchEntries = createLocalizedCatalog((): SettingsSearchEntry[] => [
  {
    targetSectionId: ACCOUNTS_ZCODE_SECTION_ID,
    title: translate(
      'auto.components.settings.accounts.search.zcodePlan.0db9d0465f',
      'GLM coding plan'
    ),
    description: translate(
      'auto.components.settings.accounts.search.zcodePlan.description',
      'Choose Z.AI or Zhipu (BigModel) and enter your GLM Coding Plan API key.'
    ),
    keywords: searchKeywords([
      ['auto.components.settings.accounts.search.zcodePlan.kw.glm', 'glm'],
      ['auto.components.settings.accounts.search.zcodePlan.kw.zai', 'zai'],
      ['auto.components.settings.accounts.search.zcodePlan.kw.zhipu', 'zhipu'],
      ['auto.components.settings.accounts.search.zcodePlan.kw.bigmodel', 'bigmodel'],
      ['auto.components.settings.accounts.search.zcodePlan.kw.codingPlan', 'coding plan'],
      ['auto.components.settings.accounts.search.zcodePlan.kw.rateLimit', 'rate limit']
    ])
  },
  {
    targetSectionId: ACCOUNTS_ZCODE_SECTION_ID,
    title: translate('auto.components.settings.ZcodePlanAccountsSection.siteTitle', 'Plan site'),
    description: translate(
      'auto.components.settings.ZcodePlanAccountsSection.siteDescription',
      'Choose Z.AI for international plans or Zhipu BigModel for mainland China.'
    )
  },
  {
    targetSectionId: ACCOUNTS_ZCODE_SECTION_ID,
    title: translate(
      'auto.components.settings.ZcodePlanAccountsSection.usageOnlyTitle',
      'Use saved key for usage tracking only'
    ),
    description: translate(
      'auto.components.settings.ZcodePlanAccountsSection.usageOnlyDescription',
      'Use the saved API key only for status-bar quota instead of ZCode chat auth. Standalone ZCode CLI keeps its own sign-in and accounts (including Start Plan); ZCode Desktop’s bundled runtime still uses its own stored Coding Plan credential if present. Turn off to also use the saved key for ZCode Coding Plan chats.'
    )
  }
])

const getAccountsZcodePlanSearchEntriesWithCliSetup = createLocalizedCatalog(
  (): SettingsSearchEntry[] => [
    ...getBaseAccountsZcodePlanSearchEntries(),
    getZcodeCliSetupSearchEntry()
  ]
)

export function getAccountsZcodePlanSearchEntries(options?: {
  includeCliSetup?: boolean
}): SettingsSearchEntry[] {
  return options?.includeCliSetup
    ? getAccountsZcodePlanSearchEntriesWithCliSetup()
    : getBaseAccountsZcodePlanSearchEntries()
}
