import { translate } from '@/i18n/i18n'
import { searchKeywords } from '../../search/settings-search-keywords'
import { createLocalizedCatalog } from '@/i18n/localized-catalog'

export const getLinearAgentSkillPaneSearchEntries = createLocalizedCatalog(() => [
  {
    title: translate('auto.components.settings.linear.agent.skill.search.title', 'Linear'),
    description: translate(
      'auto.components.settings.linear.agent.skill.search.description',
      'Linear skill status, usage examples, and links to Task Sources setup.'
    ),
    keywords: searchKeywords([
      ['auto.components.settings.linear.agent.skill.search.linear', 'linear'],
      ['auto.components.settings.linear.agent.skill.search.tickets', 'tickets'],
      ['auto.components.settings.linear.agent.skill.search.issues', 'issues'],
      ['auto.components.settings.linear.agent.skill.search.skill', 'skill'],
      ['auto.components.settings.linear.agent.skill.search.orcaLinear', 'orca-linear']
    ])
  }
])
