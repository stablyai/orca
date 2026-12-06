import { translate } from '@/i18n/i18n'
import { translateSearchKeyword } from '../search/settings-search-keywords'
import { createLocalizedCatalog } from '@/i18n/localized-catalog'

export const ACCOUNTS_ENDPOINT_PROFILES_SECTION_ID = 'accounts-endpoint-profiles'

export const getAccountsEndpointProfilesSearchEntries = createLocalizedCatalog(() => [
  {
    targetSectionId: ACCOUNTS_ENDPOINT_PROFILES_SECTION_ID,
    title: translate('accounts.endpointProfiles.title', 'Endpoint profiles'),
    description: translate(
      'accounts.endpointProfiles.searchDescription',
      'Save an OpenAI-compatible or Anthropic-compatible endpoint and API key, such as a QwenCloud Token Plan, for Claude Code or Qwen Code.'
    ),
    keywords: [
      ...translateSearchKeyword('accounts.endpointProfiles.kw.endpoint', 'endpoint'),
      ...translateSearchKeyword('accounts.endpointProfiles.kw.profile', 'profile'),
      ...translateSearchKeyword('accounts.endpointProfiles.kw.baseUrl', 'base url'),
      ...translateSearchKeyword('accounts.endpointProfiles.kw.apiKey', 'api key'),
      ...translateSearchKeyword('accounts.endpointProfiles.kw.openai', 'openai compatible'),
      ...translateSearchKeyword('accounts.endpointProfiles.kw.anthropic', 'anthropic compatible'),
      ...translateSearchKeyword('accounts.endpointProfiles.kw.qwen', 'qwen'),
      ...translateSearchKeyword('accounts.endpointProfiles.kw.tokenPlan', 'token plan'),
      ...translateSearchKeyword('accounts.endpointProfiles.kw.claude', 'claude code'),
      ...translateSearchKeyword('accounts.endpointProfiles.kw.custom', 'custom provider')
    ]
  }
])
