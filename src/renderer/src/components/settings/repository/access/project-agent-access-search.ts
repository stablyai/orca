import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import type { SettingsSearchEntry } from '../../search/settings-search'
import { searchKeywordTranslator } from '../../search/settings-search-keywords'

export function projectAgentAccessSearch(t: Translate = translate): SettingsSearchEntry {
  const translateSearchKeyword = searchKeywordTranslator(t)
  return {
    title: t('settings.project.agentAccess.title', 'Agent access'),
    description: t(
      'settings.project.agentAccess.searchDescription',
      'Allowed agents, saved accounts, and account project limits.'
    ),
    keywords: [
      ...translateSearchKeyword('settings.project.agentAccess.keyword.accountgate', 'accountgate', {
        englishOnly: true
      }),
      ...translateSearchKeyword('settings.project.agentAccess.keyword.provider', 'provider'),
      ...translateSearchKeyword('settings.project.agentAccess.keyword.vendor', 'vendor'),
      ...translateSearchKeyword('settings.project.agentAccess.keyword.email', 'email'),
      ...translateSearchKeyword('settings.project.agentAccess.keyword.account', 'account'),
      ...translateSearchKeyword('settings.project.agentAccess.keyword.block', 'block'),
      ...translateSearchKeyword('settings.project.agentAccess.keyword.allow', 'allow')
    ]
  }
}
