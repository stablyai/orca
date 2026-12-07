import { createLocalizedCatalog } from '@/i18n/localized-catalog'
import { translate } from '@/i18n/i18n'
import { translateSearchKeyword } from '../search/settings-search-keywords'

export const getAutomationsSettingsSearchEntries = createLocalizedCatalog(() => [
  {
    title: translate('auto.components.settings.automations.d92f253d2d', 'Show automations button'),
    description: translate(
      'auto.components.settings.automations.showButtonDescription',
      'Show the Automations shortcut in the sidebar.'
    ),
    keywords: [
      ...translateSearchKeyword(
        'auto.components.settings.automations.keywordAutomations',
        'automations'
      ),
      ...translateSearchKeyword('auto.components.settings.automations.keywordSchedule', 'schedule'),
      ...translateSearchKeyword('auto.components.settings.automations.keywordAgent', 'agent'),
      ...translateSearchKeyword('auto.components.settings.automations.keywordRuns', 'runs')
    ]
  },
  {
    title: translate('auto.components.settings.automations.idleCloseTitle', 'Close when idle for'),
    description: translate(
      'auto.components.settings.automations.idleCloseDescription',
      'The agent finished its turn and nothing is pending.'
    ),
    keywords: [
      ...translateSearchKeyword('auto.components.settings.automations.keywordTimeout', 'timeout'),
      ...translateSearchKeyword('auto.components.settings.automations.keywordTerminal', 'terminal')
    ]
  },
  {
    title: translate(
      'auto.components.settings.automations.waitingCloseTitle',
      'Close when waiting for you for'
    ),
    description: translate(
      'auto.components.settings.automations.waitingCloseDescription',
      'The agent is blocked on you: a permission prompt or a question.'
    ),
    keywords: [
      ...translateSearchKeyword('auto.components.settings.automations.keywordTimeout', 'timeout'),
      ...translateSearchKeyword('auto.components.settings.automations.keywordTerminal', 'terminal')
    ]
  }
])
