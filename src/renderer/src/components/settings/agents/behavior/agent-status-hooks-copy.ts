import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import { searchKeywords } from '../../search/settings-search-keywords'

const AGENT_STATUS_HOOKS_TITLE_KEY = 'auto.components.settings.agent-status-hooks-copy.7707c15abb'
const AGENT_STATUS_HOOKS_DESCRIPTION_KEY =
  'auto.components.settings.agent-status-hooks-copy.a68a642835'

export function getAgentStatusHooksTitle(t: Translate = translate): string {
  return t(AGENT_STATUS_HOOKS_TITLE_KEY, 'Agent status hooks')
}

export function getAgentStatusHooksDescription(t: Translate = translate): string {
  return t(
    AGENT_STATUS_HOOKS_DESCRIPTION_KEY,
    'Show when agents are working, waiting or done. Turning this off removes Orca’s hooks.'
  )
}

export function getAgentStatusHooksWslDescription(t: Translate = translate): string {
  return t(
    'settings.agents.agentStatusHooks.wslDescription',
    'Show when agents are working, waiting or done. Turning this off stops Orca’s status hooks on this WSL host; hook entries shared with the Windows bridge stay in place.'
  )
}

export function getAgentStatusHooksSearchKeywords(): string[] {
  return searchKeywords([
    ['auto.components.settings.agents.search.0d752916f8', 'hooks'],
    ['auto.components.settings.agents.search.6984d4291a', 'status'],
    ['auto.components.settings.agents.search.affbf130f6', 'working'],
    ['auto.components.settings.agents.search.13b20636a6', 'waiting'],
    ['auto.components.settings.agents.search.8599603496', 'done'],
    ['auto.components.settings.agents.search.ea71995548', 'remove'],
    ['auto.components.settings.agents.search.c1317fe641', 'restore'],
    ['auto.components.settings.agents.search.5963143e00', 'settings'],
    ['auto.components.settings.agents.search.042c551bc5', 'config'],
    ['auto.components.settings.agents.search.f412abbba5', 'claude', { englishOnly: true }],
    ['auto.components.settings.agents.search.5ded38b843', 'codex', { englishOnly: true }]
  ])
}
