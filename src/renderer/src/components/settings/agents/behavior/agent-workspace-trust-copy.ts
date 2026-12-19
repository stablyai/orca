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
    'Agents launched by Quibo skip the trust prompt and load project hooks and settings immediately. Turn off here or per repository to allow prompts. Unattended runs may pause until you answer. Existing trust stays in place.'
  )
}

export function getAgentWorkspaceTrustSearchKeywords(): string[] {
  return searchKeywords([
    { key: 'auto.components.settings.agents.search.agent-trust-trust', fallback: 'trust' },
    { key: 'auto.components.settings.agents.search.agent-trust-folder', fallback: 'folder' },
    { key: 'auto.components.settings.agents.search.agent-trust-worktree', fallback: 'worktree' },
    { key: 'auto.components.settings.agents.search.c64059f50d', fallback: 'prompt' },
    { key: 'auto.components.settings.agents.search.0d752916f8', fallback: 'hooks' },
    { key: 'auto.components.settings.agents.search.96ba2373b6', fallback: 'agent' },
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
