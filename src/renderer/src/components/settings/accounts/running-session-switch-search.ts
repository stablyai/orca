import { translate } from '@/i18n/i18n'
import { createLocalizedCatalog } from '@/i18n/localized-catalog'
import { translateSearchKeyword } from '../search/settings-search-keywords'

export const getRunningSessionSwitchSearchEntries = createLocalizedCatalog(() => {
  const shared = [
    ...translateSearchKeyword('auto.components.settings.accounts.search.06662af91e', 'account'),
    ...translateSearchKeyword('auto.components.settings.accounts.search.5b3f18ef4a', 'switch'),
    ...translateSearchKeyword('accounts.claude.switchSessions.keyword.restart', 'restart'),
    ...translateSearchKeyword('accounts.claude.switchSessions.keyword.running', 'running'),
    ...translateSearchKeyword('auto.components.settings.accounts.search.9c4e40cf6b', 'session')
  ]
  return {
    claude: {
      title: translate('accounts.claude.switchSessions.settingTitle', 'Running Claude terminals'),
      description: translate(
        'accounts.claude.switchSessions.settingDescription',
        'Idle sessions resume on the new account. You can restart busy sessions manually.'
      ),
      keywords: [
        ...translateSearchKeyword('auto.components.settings.accounts.search.e14049e1a8', 'claude'),
        ...shared
      ]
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
      keywords: [
        ...translateSearchKeyword('accounts.antigravity.keyword.antigravity', 'antigravity'),
        ...translateSearchKeyword('accounts.antigravity.keyword.agy', 'agy'),
        ...shared
      ]
    }
  }
})
