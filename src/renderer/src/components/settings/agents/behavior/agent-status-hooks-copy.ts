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
    { key: 'auto.components.settings.agents.search.0d752916f8', fallback: 'hooks' },
    { key: 'auto.components.settings.agents.search.6984d4291a', fallback: 'status' },
    { key: 'auto.components.settings.agents.search.affbf130f6', fallback: 'working' },
    { key: 'auto.components.settings.agents.search.13b20636a6', fallback: 'waiting' },
    { key: 'auto.components.settings.agents.search.8599603496', fallback: 'done' },
    { key: 'auto.components.settings.agents.search.ea71995548', fallback: 'remove' },
    { key: 'auto.components.settings.agents.search.c1317fe641', fallback: 'restore' },
    { key: 'auto.components.settings.agents.search.5963143e00', fallback: 'settings' },
    { key: 'auto.components.settings.agents.search.042c551bc5', fallback: 'config' },
    {
      key: 'auto.components.settings.agents.search.f412abbba5',
      fallback: 'claude',
      englishOnly: true
    },
    {
      key: 'auto.components.settings.agents.search.5ded38b843',
      fallback: 'codex',
      englishOnly: true
    }
  ])
}
