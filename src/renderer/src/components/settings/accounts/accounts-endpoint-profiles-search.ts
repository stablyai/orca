import { translate } from '@/i18n/i18n'
import { searchKeywords } from '../search/settings-search-keywords'
import { createLocalizedCatalog } from '@/i18n/localized-catalog'

export const ACCOUNTS_ENDPOINT_PROFILES_SECTION_ID = 'accounts-endpoint-profiles'

export const getAccountsEndpointProfilesSearchEntries = createLocalizedCatalog(() => [
  {
    targetSectionId: ACCOUNTS_ENDPOINT_PROFILES_SECTION_ID,
    title: translate('accounts.endpointProfiles.title', 'Endpoint profiles'),
    description: translate(
      'accounts.endpointProfiles.searchDescription',
      'Save an OpenAI-compatible or Anthropic-compatible endpoint and API key, such as OpenRouter or a QwenCloud Token Plan, for Claude Code, Qwen Code or Pi.'
    ),
    keywords: searchKeywords([
      ['accounts.endpointProfiles.kw.endpoint', 'endpoint'],
      ['accounts.endpointProfiles.kw.profile', 'profile'],
      ['accounts.endpointProfiles.kw.baseUrl', 'base url'],
      ['accounts.endpointProfiles.kw.apiKey', 'api key'],
      ['accounts.endpointProfiles.kw.openai', 'openai compatible'],
      ['accounts.endpointProfiles.kw.anthropic', 'anthropic compatible'],
      ['accounts.endpointProfiles.kw.qwen', 'qwen'],
      ['accounts.endpointProfiles.kw.tokenPlan', 'token plan'],
      ['accounts.endpointProfiles.kw.claude', 'claude code'],
      ['accounts.endpointProfiles.kw.pi', 'pi'],
      ['accounts.endpointProfiles.kw.custom', 'custom provider'],
      ['accounts.endpointProfiles.kw.openrouter', 'openrouter'],
      ['accounts.endpointProfiles.kw.moonshot', 'moonshot kimi'],
      ['accounts.endpointProfiles.kw.groq', 'groq'],
      ['accounts.endpointProfiles.kw.together', 'together ai'],
      ['accounts.endpointProfiles.kw.fireworks', 'fireworks ai']
    ])
  }
])
