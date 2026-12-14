import { translate } from '@/i18n/i18n'
import { createLocalizedCatalog } from '@/i18n/localized-catalog'
import { translateSearchKeyword } from '../search/settings-search-keywords'

export const getRunningSessionSwitchSearchEntry = createLocalizedCatalog(() => ({
  title: translate('accounts.runningSwitch.title', 'After you switch accounts'),
  description: translate(
    'accounts.runningSwitch.description',
    'What happens to chats and terminals already running when you pick another account. Busy ones finish their current turn first. New sessions always use the new account, and sessions at a limit move right away.'
  ),
  keywords: [
    ...translateSearchKeyword('auto.components.settings.accounts.search.06662af91e', 'account'),
    ...translateSearchKeyword('auto.components.settings.accounts.search.5b3f18ef4a', 'switch'),
    ...translateSearchKeyword('accounts.claude.switchSessions.keyword.restart', 'restart'),
    ...translateSearchKeyword('accounts.claude.switchSessions.keyword.running', 'running'),
    ...translateSearchKeyword('auto.components.settings.accounts.search.9c4e40cf6b', 'session'),
    ...translateSearchKeyword('accounts.runningSwitch.keyword.chat', 'chat'),
    ...translateSearchKeyword('accounts.runningSwitch.keyword.terminal', 'terminal'),
    ...translateSearchKeyword('accounts.runningSwitch.keyword.move', 'move'),
    ...translateSearchKeyword('auto.components.settings.accounts.search.e14049e1a8', 'claude'),
    ...translateSearchKeyword('accounts.antigravity.keyword.antigravity', 'antigravity'),
    ...translateSearchKeyword('accounts.antigravity.keyword.agy', 'agy')
  ]
}))
