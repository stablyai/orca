import { translate } from '@/i18n/i18n'
import { translateSearchKeyword } from '../../search/settings-search-keywords'

export const AGENT_DEFAULT_SECTION_ID = 'agents-default-agent'

export function getDefaultAgentSearchEntry() {
  return {
    targetSectionId: AGENT_DEFAULT_SECTION_ID,
    title: translate('settings.agents.defaultAgentTitle', 'Default agent'),
    description: translate(
      'settings.agents.hostDefaults',
      'Defaults for new agents on the selected host.'
    ),
    keywords: [
      ...translateSearchKeyword('auto.components.settings.agents.search.d8f3a8b8a0', 'default'),
      ...translateSearchKeyword('auto.components.settings.agents.search.96ba2373b6', 'agent'),
      ...translateSearchKeyword('settings.agents.defaultAgentAuto', 'Auto'),
      ...translateSearchKeyword('auto.components.agent.AgentCombobox.986f946354', 'Blank Terminal')
    ]
  }
}
