import { createLocalizedCatalog } from '@/i18n/localized-catalog'
import { translate } from '@/i18n/i18n'
import { searchKeywords } from '../search/settings-search-keywords'

export const getAutomationsSettingsSearchEntries = createLocalizedCatalog(() => [
  {
    title: translate('auto.components.settings.automations.d92f253d2d', 'Show Automations button'),
    description: translate(
      'auto.components.settings.automations.showButtonDescription',
      'Show the Automations shortcut in the sidebar.'
    ),
    keywords: searchKeywords([
      ['auto.components.settings.automations.keywordAutomations', 'automations'],
      ['auto.components.settings.automations.keywordSchedule', 'schedule'],
      ['auto.components.settings.automations.keywordAgent', 'agent'],
      ['auto.components.settings.automations.keywordRuns', 'runs']
    ])
  },
  {
    title: translate('auto.components.settings.automations.idleCloseTitle', 'Close when idle for'),
    description: translate(
      'auto.components.settings.automations.idleCloseDescription',
      'The agent finished its turn and nothing is pending.'
    ),
    keywords: searchKeywords([
      ['auto.components.settings.automations.keywordTimeout', 'timeout'],
      ['auto.components.settings.automations.keywordTerminal', 'terminal']
    ])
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
    keywords: searchKeywords([
      ['auto.components.settings.automations.keywordTimeout', 'timeout'],
      ['auto.components.settings.automations.keywordTerminal', 'terminal']
    ])
  }
])
