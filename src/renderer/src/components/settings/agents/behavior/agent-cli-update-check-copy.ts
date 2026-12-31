import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import { searchKeywords } from '../../search/settings-search-keywords'

export function getAgentCliUpdateCheckTitle(t: Translate = translate): string {
  return t('settings.agents.cliUpdateCheck.title', 'Agent CLI updates')
}

export function getAgentCliUpdateCheckDescription(t: Translate = translate): string {
  return t(
    'settings.agents.cliUpdateCheck.description',
    'Auto-update native Claude Code on macOS and Linux. Verified local OpenCode 2 installs, macOS Claude Code app bundles and Codex via npm on Apple silicon Macs require explicit opt-in. Update other installs manually.'
  )
}

export function getAgentCliUpdateCheckSearchKeywords(): string[] {
  return searchKeywords([
    ['agentCliUpdate.allMachines', 'All connected machines'],
    ['settings.agents.cliUpdateCheck.keywordCheckForUpdates', 'Check for agent CLI updates'],
    ['agentCliUpdate.remind', 'Update reminder'],
    ['agentCliUpdate.auto', 'Auto-update'],
    ['settings.agents.cliUpdateCheck.keywordCli', 'cli'],
    ['settings.agents.cliUpdateCheck.keywordUpdate', 'update'],
    ['settings.agents.cliUpdateCheck.keywordUpdates', 'updates'],
    ['settings.agents.cliUpdateCheck.keywordCheck', 'check'],
    ['settings.agents.cliUpdateCheck.keywordVersion', 'version']
  ])
}
