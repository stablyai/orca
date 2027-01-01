import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import { searchKeywords } from '../../search/settings-search-keywords'

export function getAgentCliUpdateCheckTitle(t: Translate = translate): string {
  return t('settings.agents.cliUpdateCheck.title', 'Agent CLI updates')
}

export function getAgentCliUpdateCheckDescription(t: Translate = translate): string {
  return t(
    'settings.agents.cliUpdateCheck.description',
    'Remind or auto-update supported CLIs (macOS, Linux); update others manually.'
  )
}

export function getAgentCliUpdateCheckSearchKeywords(): string[] {
  return searchKeywords([
    ['agentCliUpdate.allMachines', 'All connected machines'],
    ['settings.agents.cliUpdateCheck.keywordCheckForUpdates', 'Check for agent CLI updates'],
    ['agentCliUpdate.remind', 'Update reminder'],
    ['agentCliUpdate.auto', 'Auto-update'],
    ['agentCliUpdate.claudeProduct', 'Claude Code', { englishOnly: true }],
    ['agentCliUpdate.codexProduct', 'Codex CLI', { englishOnly: true, aliases: ['npm'] }],
    ['agentCliUpdate.opencode2Product', 'OpenCode 2', { englishOnly: true }],
    ['settings.agents.cliUpdateCheck.keywordCli', 'cli'],
    ['settings.agents.cliUpdateCheck.keywordUpdate', 'update'],
    ['settings.agents.cliUpdateCheck.keywordUpdates', 'updates'],
    ['settings.agents.cliUpdateCheck.keywordCheck', 'check'],
    ['settings.agents.cliUpdateCheck.keywordVersion', 'version']
  ])
}
