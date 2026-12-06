import { translate } from '@/i18n/i18n'
import { translateSearchKeyword } from '../search/settings-search-keywords'
import { createLocalizedCatalog } from '@/i18n/localized-catalog'
import type { SettingsSearchEntry } from '../search/settings-search'

export const ACCOUNTS_QWEN_TOKEN_PLAN_SECTION_ID = 'accounts-qwen-token-plan'

export const QWEN_TOKEN_PLAN_ROW_SEARCH_KEYWORDS = [
  'qwen',
  'qwencloud',
  'token plan',
  'credits',
  'cookie',
  'usage',
  'status bar'
]

export const getAccountsQwenTokenPlanSearchEntries = createLocalizedCatalog(() => [
  {
    targetSectionId: ACCOUNTS_QWEN_TOKEN_PLAN_SECTION_ID,
    title: translate(
      'auto.components.settings.accounts.search.qwenTokenPlan.title',
      'QwenCloud Token Plan'
    ),
    description: translate(
      'auto.components.settings.accounts.search.qwenTokenPlan.description',
      'Track QwenCloud Token Plan monthly credits in the status bar. Paste the console Cookie header.'
    ),
    keywords: [
      ...translateSearchKeyword(
        'auto.components.settings.accounts.search.qwenTokenPlan.kw.qwen',
        'qwen'
      ),
      ...translateSearchKeyword(
        'auto.components.settings.accounts.search.qwenTokenPlan.kw.qwencloud',
        'qwencloud'
      ),
      ...translateSearchKeyword(
        'auto.components.settings.accounts.search.qwenTokenPlan.kw.tokenPlan',
        'token plan'
      ),
      ...translateSearchKeyword(
        'auto.components.settings.accounts.search.qwenTokenPlan.kw.cookie',
        'cookie'
      ),
      ...translateSearchKeyword(
        'auto.components.settings.accounts.search.qwenTokenPlan.kw.credits',
        'credits'
      ),
      ...translateSearchKeyword('auto.components.settings.accounts.search.86edc96bc9', 'status bar')
    ]
  }
])

export const getAccountsQwenTokenPlanRowSearchEntries = createLocalizedCatalog(
  (): SettingsSearchEntry[] => [
    {
      title: translate(
        'auto.components.settings.QwenTokenPlanAccountsSection.cookieTitle',
        'Cookie header'
      ),
      description: translate(
        'auto.components.settings.QwenTokenPlanAccountsSection.cookieDescription',
        'Sign in at home.qwencloud.com, open browser developer tools, and copy the Cookie header of any request. Stored encrypted when the OS supports it.'
      ),
      keywords: QWEN_TOKEN_PLAN_ROW_SEARCH_KEYWORDS
    },
    {
      title: translate(
        'auto.components.settings.QwenTokenPlanAccountsSection.usageTitle',
        'Plan credits'
      ),
      description: translate(
        'auto.components.settings.QwenTokenPlanAccountsSection.usageDescription',
        'Credits used this month for the linked Token Plan.'
      ),
      keywords: QWEN_TOKEN_PLAN_ROW_SEARCH_KEYWORDS
    }
  ]
)
