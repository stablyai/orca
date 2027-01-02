import { translate } from '@/i18n/i18n'
import { createLocalizedCatalog } from '@/i18n/localized-catalog'
import { searchKeywords } from '../search/settings-search-keywords'

export const getRunningSessionSwitchSearchEntries = createLocalizedCatalog(() => {
  const shared = searchKeywords([
    ['auto.components.settings.accounts.search.06662af91e', 'account'],
    ['auto.components.settings.accounts.search.5b3f18ef4a', 'switch'],
    ['accounts.claude.switchSessions.keyword.restart', 'restart'],
    ['accounts.claude.switchSessions.keyword.running', 'running'],
    ['auto.components.settings.accounts.search.9c4e40cf6b', 'session']
  ])
  return {
    claude: {
      title: translate('accounts.claude.switchSessions.settingTitle', 'Running Claude terminals'),
      description: translate(
        'accounts.claude.switchSessions.settingDescription',
        'Idle sessions resume on the new account. You can restart busy sessions manually.'
      ),
      keywords: searchKeywords([
        ['auto.components.settings.accounts.search.e14049e1a8', 'claude'],
        ...shared
      ])
    },
    antigravity: {
      title: translate(
        'accounts.antigravity.switchSessions.settingTitle',
        'Running Antigravity terminals'
      ),
      description: translate(
        'accounts.antigravity.switchSessions.settingDescription',
        'Idle sessions with saved chats resume on the new account. Other sessions keep running until you restart them.'
      ),
      keywords: searchKeywords([
        ['accounts.antigravity.keyword.antigravity', 'antigravity'],
        ['accounts.antigravity.keyword.agy', 'agy'],
        ...shared
      ])
    }
  }
})
