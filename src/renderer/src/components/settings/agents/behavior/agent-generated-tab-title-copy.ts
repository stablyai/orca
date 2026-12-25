import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import { searchKeywords } from '../../search/settings-search-keywords'

const AGENT_GENERATED_TAB_TITLES_TITLE_KEY =
  'auto.components.settings.agent-generated-tab-title-copy.19ad21615a'
const AGENT_GENERATED_TAB_TITLES_DESCRIPTION_KEY =
  'auto.components.settings.agent-generated-tab-title-copy.b036c7a409'

export function getAgentGeneratedTabTitlesTitle(t: Translate = translate): string {
  return t(AGENT_GENERATED_TAB_TITLES_TITLE_KEY, 'Name tabs automatically')
}

export function getAgentGeneratedTabTitlesDescription(t: Translate = translate): string {
  return t(
    AGENT_GENERATED_TAB_TITLES_DESCRIPTION_KEY,
    'Titles come from the first agent prompt unless you rename the tab.'
  )
}

export function getAgentGeneratedTabTitlesSearchKeywords(): string[] {
  return searchKeywords([
    ['auto.components.settings.agents.search.96ba2373b6', 'agent'],
    ['auto.components.settings.agents.search.be7ea3553b', 'tab'],
    ['auto.components.settings.agents.search.6956646a1e', 'title'],
    ['auto.components.settings.agents.search.32836788b0', 'generated title'],
    ['auto.components.settings.agents.search.966890236d', 'name'],
    ['auto.components.settings.agents.search.848dcae8d3', 'generated'],
    ['auto.components.settings.agents.search.52115d0d7c', 'auto'],
    ['auto.components.settings.agents.search.c64059f50d', 'prompt'],
    ['auto.components.settings.agents.search.5784ae8c43', 'rename'],
    ['auto.components.settings.agents.search.8a17fd6026', 'stable'],
    ['auto.components.settings.agents.search.a79d266f71', 'session'],
    ['auto.components.settings.agents.search.afbf35be68', 'stable session']
  ])
}
