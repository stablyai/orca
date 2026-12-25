import { translate } from '@/i18n/i18n'
import { createLocalizedCatalog } from '@/i18n/localized-catalog'
import { translateSearchKeyword, uniqueKeywords } from '../search/settings-search-keywords'

export const ACCOUNTS_MINIMAX_SECTION_ID = 'accounts-minimax'

export const getAccountsMiniMaxRowKeywords = createLocalizedCatalog(() => ({
  endpoint: [
    ...translateSearchKeyword('auto.components.settings.accounts.search.d16378a88f', 'minimax'),
    ...translateSearchKeyword('auto.components.settings.accounts.search.b2c4e7f1a8', 'endpoint'),
    ...translateSearchKeyword('settings.accounts.search.region', 'region'),
    ...translateSearchKeyword('auto.components.settings.notifications.search.host', 'host'),
    ...translateSearchKeyword('auto.components.settings.accounts.search.5d8f1a3b7c', 'china', {
      aliases: ['cn']
    }),
    ...translateSearchKeyword('auto.components.settings.accounts.search.7e2a4b8c1d', 'overseas'),
    ...translateSearchKeyword('auto.components.settings.accounts.search.3a9b6d2c4e', 'api key')
  ],
  groupId: [
    ...translateSearchKeyword('auto.components.settings.accounts.search.d16378a88f', 'minimax'),
    ...translateSearchKeyword('settings.accounts.search.group', 'group'),
    ...translateSearchKeyword('auto.components.settings.accounts.search.421c6be25e', 'id'),
    ...translateSearchKeyword('auto.components.settings.accounts.search.e949b08ffb', 'rate limit')
  ],
  model: [
    ...translateSearchKeyword('auto.components.settings.accounts.search.d16378a88f', 'minimax'),
    ...translateSearchKeyword(
      'auto.components.settings.commit.message.ai.search.8e0bcc5d99',
      'model',
      { aliases: ['general'] }
    ),
    ...translateSearchKeyword('auto.components.settings.accounts.search.e949b08ffb', 'rate limit')
  ],
  cookie: [
    ...translateSearchKeyword('auto.components.settings.accounts.search.d16378a88f', 'minimax'),
    ...translateSearchKeyword('auto.components.settings.accounts.search.61f7d1fcbe', 'cookie'),
    ...translateSearchKeyword('auto.components.settings.accounts.search.9c4e40cf6b', 'session'),
    ...translateSearchKeyword('auto.components.settings.accounts.search.e949b08ffb', 'rate limit'),
    ...translateSearchKeyword('auto.components.settings.accounts.search.86edc96bc9', 'status bar')
  ],
  apiKey: [
    ...translateSearchKeyword('auto.components.settings.accounts.search.d16378a88f', 'minimax'),
    ...translateSearchKeyword('auto.components.settings.accounts.search.3a9b6d2c4e', 'api key', {
      aliases: ['api', 'key', 'bearer']
    }),
    ...translateSearchKeyword('auto.components.settings.accounts.search.5d8f1a3b7c', 'china', {
      aliases: ['cn']
    }),
    ...translateSearchKeyword('auto.components.settings.accounts.search.e949b08ffb', 'rate limit')
  ]
}))

export const getAccountsMiniMaxSearchEntries = createLocalizedCatalog(() => [
  {
    targetSectionId: ACCOUNTS_MINIMAX_SECTION_ID,
    title: translate('auto.components.settings.accounts.search.9b6ce52c36', 'MiniMax usage'),
    description: translate(
      'auto.components.settings.accounts.search.f8374c3151',
      'Choose the overseas or China endpoint, then add a session cookie or API key.'
    ),
    keywords: uniqueKeywords(Object.values(getAccountsMiniMaxRowKeywords()).flat())
  },
  {
    targetSectionId: ACCOUNTS_MINIMAX_SECTION_ID,
    title: translate('auto.components.settings.AccountsPane.bf160bb6c0', 'Group ID override'),
    description: translate(
      'auto.components.settings.AccountsPane.b1e2743313',
      'Optional. Leave blank to use minimax_group_id_v2 from the cookie.'
    ),
    keywords: getAccountsMiniMaxRowKeywords().groupId
  },
  {
    targetSectionId: ACCOUNTS_MINIMAX_SECTION_ID,
    title: translate('auto.components.settings.AccountsPane.4ff2af7524', 'Usage model names'),
    description: translate(
      'auto.components.settings.AccountsPane.5cf4b0f85f',
      'Optional comma-separated model names. Leave as general unless MiniMax returns a model-specific error.'
    ),
    keywords: getAccountsMiniMaxRowKeywords().model
  }
])
