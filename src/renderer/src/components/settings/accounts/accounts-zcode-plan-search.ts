import { translate } from '@/i18n/i18n'
import { createLocalizedCatalog } from '@/i18n/localized-catalog'
import { getZcodeCliSetupSearchEntry } from '../agents/launch/zcode-cli-setup-search'
import type { SettingsSearchEntry } from '../search/settings-search'
import { translateSearchKeyword } from '../search/settings-search-keywords'

export const ACCOUNTS_ZCODE_SECTION_ID = 'accounts-zcode'

export const ZCODE_SEARCH_KEYWORDS = [
  'glm',
  'zai',
  'z.ai',
  'zhipu',
  'bigmodel',
  'coding plan',
  'usage',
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
  },
  {
    targetSectionId: ACCOUNTS_ZCODE_SECTION_ID,
    title: translate('auto.components.settings.ZcodePlanAccountsSection.siteTitle', 'Plan site'),
    description: translate(
      'auto.components.settings.ZcodePlanAccountsSection.siteDescription',
      'Choose Z.AI for international plans or Zhipu BigModel for mainland China.'
    ),
    keywords: ZCODE_SEARCH_KEYWORDS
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
