// @protected-copy: folder trust setting copy.
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import { searchKeywords } from '../../search/settings-search-keywords'

export function getAgentWorkspaceTrustTitle(t: Translate = translate): string {
  return t(
    'auto.components.settings.agent-workspace-trust-copy.title',
    'Automatically trust folders for agents'
  )
}

export function getAgentWorkspaceTrustDescription(t: Translate = translate): string {
  return t(
    'auto.components.settings.agent-workspace-trust-copy.description',
    'Agents launched by Orca skip the trust prompt and load project hooks and settings immediately. Turn off here or per repository to allow prompts. Unattended runs may pause until you answer. Existing trust stays in place.'
  )
}

export function getAgentWorkspaceTrustSearchKeywords(): string[] {
  return searchKeywords([
    ['auto.components.settings.agents.search.agent-trust-trust', 'trust'],
    ['auto.components.settings.agents.search.agent-trust-folder', 'folder'],
    ['auto.components.settings.agents.search.agent-trust-worktree', 'worktree'],
    ['auto.components.settings.agents.search.c64059f50d', 'prompt'],
    ['auto.components.settings.agents.search.0d752916f8', 'hooks'],
    ['auto.components.settings.agents.search.96ba2373b6', 'agent'],
    ['auto.components.settings.agents.search.f412abbba5', 'claude', { englishOnly: true }],
    ['auto.components.settings.agents.search.5ded38b843', 'codex', { englishOnly: true }]
  ])
}
